/**
 * Adaptador da API para o SaaS (Supabase).
 *
 * Implementa o mesmo contrato `ApiElectron` que o adaptador web/desktop,
 * mas por baixo fala com o Supabase (Postgres + Auth + RLS).
 *
 * - A anon key é pública por design; a segurança vem das políticas de RLS.
 * - O token de sessão do Supabase é gerenciado pelo cliente (localStorage).
 * - Os dados ficam em tabelas relacionais (lancamentos, salarios, extras...).
 */
import type {
  ApiElectron,
  CachePersistido,
  RespostaEscrita,
} from '@/types/api-electron';
import type {
  Categoria,
  DadosExtra,
  DadosMensais,
  DadosLembrete,
  DadosSalario,
  FormaPgto,
  InfoAba,
  LancamentoMensal,
  Lembrete,
  LinhaExtra,
  LinhaSalario,
  LoginResposta,
  MesSnapshot,
  PayloadEscrita,
  PayloadLogin,
  PayloadVerificar,
  QuemPaga,
  Registro,
  Resposta,
  RespostaAbas,
  RespostaDashboard,
  RespostaErro,
  RespostaListarExtra,
  RespostaListarMensal,
  RespostaListarSalario,
  RespostaListas,
  ResumoDashboard,
  SiglaMes,
  SnapshotAno,
  StatusLembrete,
  RespostaLembretes,
  RespostaStatusLembretes,
  RespostaAdicionarLembrete,
  RespostaEditarLembrete,
  RespostaRemoverLembrete,
  RespostaTestarLembrete,
  RespostaInstalarLembretes,
  TokenResposta,
  TipoPagamento,
} from '@/types/api-types';
import { LISTAS } from '@/types/api-types';
import type {
  ConfigLocal,
  DadosLocais,
  RegistroFerias,
  RegistroHoraExtra,
  RegistroManutencao,
} from '@/types/dados-locais';
import { supabase } from '@/lib/supabase';
import { addMeses } from '@/lib/calculos';

const MESES: SiglaMes[] = [
  'JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN',
  'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ',
];

const CACHE_KEY = 'gg_cache_v1';
const LOCAL_KEY = 'gg_dados_locais_v1';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function erro(mensagem: string, codigo: RespostaErro['codigo'] = 'ERRO_DESCONHECIDO'): RespostaErro {
  return { sucesso: false, erro: mensagem, codigo };
}

function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function inteiro(v: unknown): number | null {
  const n = num(v);
  return n === null ? null : Math.round(n);
}

function siglaMes(mes: number): SiglaMes {
  return MESES[Math.min(Math.max(mes, 1), 12) - 1];
}

function nomeAba(mes: number, ano: number): string {
  return `${siglaMes(mes)} ${String(ano).slice(-2)}`;
}

/** "JAN 26" -> { ano: 2026, mes: 1 } */
function parseAba(aba: string): { ano: number; mes: number } | null {
  const m = aba.trim().toUpperCase().match(/^([A-Z]{3,4})\s+(\d{2,4})$/);
  if (!m) return null;
  const sigla = m[1];
  const idx = MESES.findIndex((s) => s === sigla || (sigla === 'MAIO' && s === 'MAI'));
  if (idx < 0) return null;
  let ano = parseInt(m[2], 10);
  if (ano < 100) ano += 2000;
  return { ano, mes: idx + 1 };
}

async function getUserId(): Promise<string | null> {
  const { data } = await supabase.auth.getUser();
  return data.user?.id ?? null;
}

function tabelaDaAba(aba: string): 'lancamentos' | 'salarios' | 'extras' | null {
  const a = aba.trim().toLowerCase();
  if (a.startsWith('salário') || a.startsWith('salario')) return 'salarios';
  if (a.startsWith('extras')) return 'extras';
  if (parseAba(aba)) return 'lancamentos';
  return null;
}

/**
 * FREELANCE = soma dos extras GANHOS do mês (mesma lógica do SUMIF da
 * planilha). Calculado na leitura para sempre refletir os extras atuais.
 */
async function calcularFreelance(
  uid: string,
  ano: number,
  mes?: number,
): Promise<Map<number, number>> {
  let q = supabase.from('extras').select('mes, valor').eq('user_id', uid).eq('ano', ano).eq('tipo', 'ganho');
  if (mes != null) q = q.eq('mes', mes);
  const { data, error } = await q;
  const mapa = new Map<number, number>();
  if (error) return mapa;
  for (const r of (data ?? []) as Record<string, unknown>[]) {
    const m = inteiro(r.mes) ?? 1;
    mapa.set(m, (mapa.get(m) ?? 0) + (num(r.valor) ?? 0));
  }
  return mapa;
}

function rowToLancamento(r: Record<string, unknown>): LancamentoMensal {
  const base: LancamentoMensal = {
    CATEGORIA: String(r.categoria ?? '') as Categoria,
    VALOR: num(r.valor) ?? 0,
    DESCRIÇÃO: String(r.descricao ?? ''),
    'FORMA DE PGTO': String(r.forma_pgt ?? '') as FormaPgto,
    TIPO: String(r.tipo ?? '') as TipoPagamento,
    'QUEM PAGA': String(r.quem_paga ?? '') as QuemPaga,
    DATA: String(r.data ?? ''),
    OBSERVAÇÃO: String(r.observacao ?? ''),
  };
  if (r.grupo_id) base.GRUPO_ID = String(r.grupo_id);
  if (r.grupo_tipo === 'recorrente' || r.grupo_tipo === 'parcela') base.GRUPO_TIPO = r.grupo_tipo;
  if (r.grupo_indice != null) base.GRUPO_INDICE = inteiro(r.grupo_indice) ?? undefined;
  if (r.grupo_total != null) base.GRUPO_TOTAL = inteiro(r.grupo_total) ?? undefined;
  return base;
}

function rowToSalario(r: Record<string, unknown>, freelanceCalculado?: number): LinhaSalario {
  const base = num(r.base) ?? 0;
  const decimo = num(r.decimo_terco) ?? 0;
  const ferias = num(r.ferias) ?? 0;
  const ajuda = num(r.ajuda_custo) ?? 0;
  const horaExtra = num(r.hora_extra) ?? 0;
  const outros = num(r.outros) ?? 0;
  const ticket = num(r.ticket) ?? 0;
  const freelance = freelanceCalculado ?? num(r.freelance) ?? 0;
  // TOTAL GANHOS = base + 13º + férias + outros + freelance (informativos ficam de fora)
  const totalGanhos = base + decimo + ferias + outros + freelance;
  return {
    'MÊS': siglaMes(inteiro(r.mes) ?? 1),
    'SALÁRIO BASE': base,
    '13º': decimo,
    'FÉRIAS': ferias,
    'AJUDA CUSTO (info)': ajuda,
    'HORA EXTRA (info)': horaExtra,
    OUTROS: outros,
    TICKET: ticket,
    FREELANCE: freelance,
    'TOTAL GANHOS': totalGanhos,
    OBSERVAÇÃO: String(r.observacao ?? ''),
  };
}

function rowToExtra(r: Record<string, unknown>): LinhaExtra {
  return {
    'MÊS': siglaMes(inteiro(r.mes) ?? 1),
    CATEGORIA: String(r.categoria ?? ''),
    DESCRIÇÃO: String(r.descricao ?? ''),
    VALOR: num(r.valor) ?? 0,
    DATA: String(r.data ?? ''),
    CLIENTE: r.cliente == null ? undefined : String(r.cliente),
    DESPESAS_CLIENTE:
      r.despesas_cliente == null ? undefined : num(r.despesas_cliente) ?? 0,
    GANHOS_PECAS: r.ganhos_pecas == null ? undefined : num(r.ganhos_pecas) ?? 0,
    GANHOS_SERVICOS: r.ganhos_servicos == null ? undefined : num(r.ganhos_servicos) ?? 0,
    MINHAS_DESPESAS: r.minhas_despesas == null ? undefined : num(r.minhas_despesas) ?? 0,
  };
}

/**
 * Mês (1-12) do lançamento: prefere a DATA; cai para a sigla MÊS; senão 1.
 * (Antes os extras eram sempre salvos com mes=1, o que quebrava o FREELANCE
 * por mês na aba Salário.)
 */
function mesDeExtra(dados: DadosExtra): number {
  const data = dados.DATA ?? '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(data);
  if (m) {
    const mes = Number(m[2]);
    if (mes >= 1 && mes <= 12) return mes;
  }
  const sigla = String(dados['MÊS'] ?? '').trim().toUpperCase().slice(0, 3);
  const idx = MESES.findIndex((s) => s === sigla);
  return idx >= 0 ? idx + 1 : 1;
}

function rowToHoraExtra(r: Record<string, unknown>): RegistroHoraExtra {
  return {
    id: String(r.id),
    data: String(r.data ?? ''),
    chegada: String(r.entrada ?? ''),
    almocoInicio: String(r.almoco_inicio ?? ''),
    almocoFim: String(r.almoco_fim ?? ''),
    saidaEmpresa: String(r.saida ?? ''),
    // Sem coluna no banco (migração 006 não rodada) → vazio, igual ao comportamento atual.
    fimPlantao: r.fim_plantao == null ? '' : String(r.fim_plantao).slice(0, 5),
    observacao: '',
  };
}

function rowToFerias(r: Record<string, unknown>): RegistroFerias {
  return {
    id: String(r.id),
    periodo: String(r.periodo ?? ''),
    inicio: String(r.inicio ?? ''),
    fim: String(r.fim ?? ''),
    diasRetirados: inteiro(r.dias) ?? 0,
    // Sem coluna no banco (migração 005 não rodada) → 0, igual ao comportamento atual.
    diasVendidos: r.dias_vendidos == null ? 0 : inteiro(r.dias_vendidos) ?? 0,
    observacao: String(r.observacao ?? ''),
  };
}

function rowToManutencao(r: Record<string, unknown>): RegistroManutencao {
  const km = inteiro(r.km);
  const proxKm = inteiro(r.prox_km);
  let intervaloDataMeses = 0;
  if (r.data && r.prox_data) {
    const d1 = new Date(String(r.data));
    const d2 = new Date(String(r.prox_data));
    const diffMs = d2.getTime() - d1.getTime();
    intervaloDataMeses = Math.round(diffMs / (1000 * 60 * 60 * 24 * 30));
  }
  return {
    id: String(r.id),
    descricao: String(r.item ?? ''),
    data: String(r.data ?? ''),
    km: km ?? undefined,
    valor: num(r.valor) ?? 0,
    mecanico: String(r.mecanico ?? ''),
    lojaPecas: String(r.observacao ?? ''),
    observacao: '',
    intervaloDataMeses,
    intervaloKm: km != null && proxKm != null ? proxKm - km : undefined,
  };
}

function computeResumo(
  lancamentos: Record<string, unknown>[],
  ano: number,
  agrupar: string,
): ResumoDashboard {
  const somaPorCategoria = new Map<string, number>();
  const somaPorMes = new Map<number, number>();
  let totalGeral = 0;

  for (const r of lancamentos) {
    const valor = num(r.valor) ?? 0;
    totalGeral += valor;
    const mes = inteiro(r.mes) ?? 1;
    somaPorMes.set(mes, (somaPorMes.get(mes) ?? 0) + valor);

    const chave =
      agrupar === 'TIPO'
        ? String(r.tipo ?? '')
        : agrupar === 'FORMA DE PGTO'
          ? String(r.forma_pgt ?? '')
          : agrupar === 'QUEM PAGA'
            ? String(r.quem_paga ?? '')
            : String(r.categoria ?? '');
    somaPorCategoria.set(chave, (somaPorCategoria.get(chave) ?? 0) + valor);
  }

  const categorias = Array.from(somaPorCategoria.entries())
    .map(([categoria, total]) => ({ categoria, total: Math.round(total * 100) / 100 }))
    .sort((a, b) => b.total - a.total);

  const meses = MESES.map((mes, i) => ({
    mes,
    total: Math.round((somaPorMes.get(i + 1) ?? 0) * 100) / 100,
  }));

  return {
    sucesso: true,
    ano,
    chaveAgrupamento: agrupar || 'CATEGORIA',
    totalGeral: Math.round(totalGeral * 100) / 100,
    categorias,
    meses,
    abasConsideradas: [],
  };
}

function lerCache<T>(chave: string): T | null {
  try {
    const texto = localStorage.getItem(chave);
    return texto ? (JSON.parse(texto) as T) : null;
  } catch {
    return null;
  }
}

function gravarCache(chave: string, valor: unknown): void {
  try {
    localStorage.setItem(chave, JSON.stringify(valor));
  } catch {
    // armazenamento indisponível
  }
}

// ---------------------------------------------------------------------------
// lembretes (SaaS: tabela `lembretes`; o envio de e-mail era feito pelo
// Google Apps Script e não existe aqui — o lembrete fica salvo no banco)
// ---------------------------------------------------------------------------

function rowToLembrete(r: Record<string, unknown>): Lembrete {
  const statusBruto = String(r.status ?? 'PENDENTE').toUpperCase();
  const status: StatusLembrete =
    statusBruto === 'ENVIADO' || statusBruto === 'CANCELADO' ? statusBruto : 'PENDENTE';
  return {
    id: String(r.id),
    titulo: String(r.titulo ?? ''),
    dataCriacao: String(r.created_at ?? '').slice(0, 19).replace('T', ' '),
    dataLembrete: String(r.data ?? '').slice(0, 10),
    email: String(r.email ?? ''),
    whatsapp: String(r.whatsapp ?? ''),
    mensagem: String(r.mensagem ?? ''),
    enviadoEmail: false,
    enviadoWhatsapp: false,
    eventoId: '',
    status,
    enviadoEm: '',
    erro: '',
  };
}

async function opListarLembretes(): Promise<RespostaLembretes> {
  const uid = await getUserId();
  if (!uid) return erro('Faça login.', 'NAO_AUTORIZADO');
  const { data, error } = await supabase
    .from('lembretes')
    .select('*')
    .eq('user_id', uid)
    .order('data', { ascending: true });
  if (error) return erro(error.message);
  return {
    sucesso: true,
    lembretes: ((data ?? []) as Record<string, unknown>[]).map(rowToLembrete),
  };
}

async function opStatusLembretes(): Promise<RespostaStatusLembretes> {
  const uid = await getUserId();
  if (!uid) return erro('Faça login.', 'NAO_AUTORIZADO');
  const { count, error } = await supabase
    .from('lembretes')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', uid);
  if (error) return erro(error.message);
  return {
    sucesso: true,
    aba: 'lembretes',
    total: count ?? 0,
    gatilhoAtivo: false,
    fuso: 'America/Sao_Paulo',
    emailRestante: -1,
  };
}

async function opAdicionarLembrete(
  dados: DadosLembrete,
): Promise<RespostaAdicionarLembrete> {
  const uid = await getUserId();
  if (!uid) return erro('Faça login.', 'NAO_AUTORIZADO');
  const { data, error } = await supabase
    .from('lembretes')
    .insert({
      user_id: uid,
      titulo: dados.titulo,
      descricao: dados.mensagem,
      data: dados.dataLembrete || null,
      mensagem: dados.mensagem,
      email: dados.email,
      whatsapp: dados.whatsapp,
      status: 'PENDENTE',
      ativo: true,
    })
    .select()
    .single();
  if (error) return erro(error.message);
  return { sucesso: true, lembrete: rowToLembrete(data as Record<string, unknown>) };
}

async function opEditarLembrete(
  id: string,
  dados: DadosLembrete,
): Promise<RespostaEditarLembrete> {
  const atualizacao: Record<string, unknown> = {
    titulo: dados.titulo,
    descricao: dados.mensagem,
    data: dados.dataLembrete || null,
    mensagem: dados.mensagem,
    email: dados.email,
    whatsapp: dados.whatsapp,
  };
  if (dados.status) atualizacao.status = dados.status;

  const { data, error } = await supabase
    .from('lembretes')
    .update(atualizacao)
    .eq('id', id)
    .select()
    .single();
  if (error) return erro(error.message);
  return { sucesso: true, lembrete: rowToLembrete(data as Record<string, unknown>) };
}

async function opRemoverLembrete(id: string): Promise<RespostaRemoverLembrete> {
  const { error } = await supabase.from('lembretes').delete().eq('id', id);
  if (error) return erro(error.message);
  return { sucesso: true, removido: true, id };
}

// ---------------------------------------------------------------------------
// adaptador
// ---------------------------------------------------------------------------

export function criarApiSupabase(): ApiElectron {
  const api: ApiElectron = {
    janela: undefined,

    // ---- autenticação ----
    login: async (payload: PayloadLogin): Promise<LoginResposta> => {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: payload.usuario,
        password: payload.senha,
      });
      if (error || !data.session) {
        return erro(error?.message ?? 'Usuário ou senha inválidos.', 'CREDENCIAIS_INVALIDAS');
      }
      return {
        sucesso: true,
        token: data.session.access_token,
        usuario: data.user?.email ?? payload.usuario,
      };
    },

    verificar: async (_payload: PayloadVerificar): Promise<TokenResposta> => {
      const { data } = await supabase.auth.getSession();
      if (!data.session) {
        return erro('Sessão inválida ou expirada.', 'TOKEN_INVALIDO');
      }
      return {
        sucesso: true,
        token: data.session.access_token,
        usuario: data.session.user.email ?? '',
      };
    },

    logout: async (): Promise<void> => {
      await supabase.auth.signOut();
    },

    // ---- leituras ----
    getAbas: async (): Promise<RespostaAbas> => {
      const uid = await getUserId();
      if (!uid) return erro('Faça login.', 'NAO_AUTORIZADO');

      const [{ data: lanc, error: e1 }, { data: sal, error: e2 }] = await Promise.all([
        supabase.from('lancamentos').select('ano'),
        supabase.from('salarios').select('ano'),
      ]);
      if (e1) return erro(e1.message);
      if (e2) return erro(e2.message);

      const anos = Array.from(
        new Set([...(lanc ?? []).map((r) => r.ano), ...(sal ?? []).map((r) => r.ano)]),
      ).sort((a, b) => a - b);

      const abas: InfoAba[] = [];
      for (const ano of anos) {
        for (let mes = 1; mes <= 12; mes++) {
          abas.push({
            aba: nomeAba(mes, ano),
            tipo: 'MENSAL',
            label: 'Mensal',
            ano,
            mes: siglaMes(mes),
            oculta: false,
            indice: mes - 1,
          });
        }
      }
      return { sucesso: true, abas };
    },

    getAno: async (ano: number): Promise<Resposta<SnapshotAno>> => {
      const uid = await getUserId();
      if (!uid) return erro('Faça login.', 'NAO_AUTORIZADO');

      const [lancRes, salRes, extRes] = await Promise.all([
        supabase.from('lancamentos').select('*').eq('ano', ano).eq('user_id', uid),
        supabase.from('salarios').select('*').eq('ano', ano).eq('user_id', uid),
        supabase.from('extras').select('*').eq('ano', ano).eq('user_id', uid),
      ]);
      if (lancRes.error) return erro(lancRes.error.message);
      if (salRes.error) return erro(salRes.error.message);
      if (extRes.error) return erro(extRes.error.message);

      const lanc = (lancRes.data ?? []) as Record<string, unknown>[];
      const sal = (salRes.data ?? []) as Record<string, unknown>[];
      const ext = (extRes.data ?? []) as Record<string, unknown>[];

      const meses: Partial<Record<SiglaMes, MesSnapshot | null>> = {};
      for (let mes = 1; mes <= 12; mes++) {
        const regs = lanc
          .filter((r) => inteiro(r.mes) === mes)
          .map((r) => ({ linha: String(r.id), dados: rowToLancamento(r) }));
        const total = regs.reduce((s, r) => s + (r.dados.VALOR || 0), 0);
        meses[siglaMes(mes)] = {
          aba: nomeAba(mes, ano),
          registros: regs,
          totalLancado: Math.round(total * 100) / 100,
        };
      }

      // FREELANCE por mês = soma dos extras ganhos (mesmo SUMIF da planilha)
      const freelancePorMes = new Map<number, number>();
      for (const r of ext) {
        if (r.tipo !== 'ganho') continue;
        const m = inteiro(r.mes) ?? 1;
        freelancePorMes.set(m, (freelancePorMes.get(m) ?? 0) + (num(r.valor) ?? 0));
      }

      const salRegs: Registro<LinhaSalario>[] = sal
        .slice()
        .sort((a, b) => (inteiro(a.mes) ?? 0) - (inteiro(b.mes) ?? 0))
        .map((r) => ({
          linha: String(r.id),
          dados: rowToSalario(r, freelancePorMes.get(inteiro(r.mes) ?? 1) ?? 0),
        }));

      const ganhos = ext
        .filter((r) => r.tipo === 'ganho')
        .map((r) => ({ linha: String(r.id), dados: rowToExtra(r) }));
      const gastos = ext
        .filter((r) => r.tipo === 'gasto')
        .map((r) => ({ linha: String(r.id), dados: rowToExtra(r) }));

      return {
        sucesso: true,
        ano,
        meses,
        mesesFaltando: [],
        salario: salRegs.length
          ? { aba: `Salário ${ano}`, registros: salRegs }
          : null,
        // A aba "Extras" existe para todo ano criado (pode simplesmente estar vazia)
        extras: { aba: `Extras ${ano}`, ganhos, gastos },
        resumo: computeResumo(lanc, ano, 'CATEGORIA'),
      };
    },

    getDashboard: async (ano: number, agrupar = 'CATEGORIA'): Promise<RespostaDashboard> => {
      const uid = await getUserId();
      if (!uid) return erro('Faça login.', 'NAO_AUTORIZADO');
      const { data, error } = await supabase
        .from('lancamentos')
        .select('*')
        .eq('ano', ano)
        .eq('user_id', uid);
      if (error) return erro(error.message);
      return computeResumo((data ?? []) as Record<string, unknown>[], ano, agrupar);
    },

    getListas: async (): Promise<RespostaListas> => {
      return { sucesso: true, listas: LISTAS as unknown as Record<string, string[]> };
    },

    listar: async (
      aba: string,
      tabela?: 'ganhos' | 'gastos',
    ): Promise<RespostaListarMensal | RespostaListarSalario | RespostaListarExtra> => {
      const uid = await getUserId();
      if (!uid) return erro('Faça login.', 'NAO_AUTORIZADO');

      const tabelaAlvo = tabelaDaAba(aba);
      if (!tabelaAlvo) return erro('Aba inválida.', 'PARAMETRO_AUSENTE');

      if (tabelaAlvo === 'lancamentos') {
        const parsed = parseAba(aba);
        if (!parsed) return erro('Aba inválida.', 'PARAMETRO_AUSENTE');
        const { data, error } = await supabase
          .from('lancamentos')
          .select('*')
          .eq('ano', parsed.ano)
          .eq('mes', parsed.mes)
          .eq('user_id', uid);
        if (error) return erro(error.message);
        const regs = ((data ?? []) as Record<string, unknown>[]).map((r) => ({
          linha: String(r.id),
          dados: rowToLancamento(r),
        }));
        const total = regs.reduce((s, r) => s + (r.dados.VALOR || 0), 0);
        const resp: RespostaListarMensal = {
          sucesso: true,
          aba,
          tipo: 'MENSAL',
          cabecalhos: ['CATEGORIA', 'VALOR', 'DESCRIÇÃO', 'FORMA DE PGTO', 'TIPO', 'QUEM PAGA', 'DATA', 'OBSERVAÇÃO'],
          total: Math.round(total * 100) / 100,
          registros: regs,
        };
        return resp;
      }

      if (tabelaAlvo === 'salarios') {
        const ano = parseInt(aba.replace(/\D/g, ''), 10);
        const [{ data, error }, freelancePorMes] = await Promise.all([
          supabase
            .from('salarios')
            .select('*')
            .eq('ano', ano)
            .eq('user_id', uid),
          calcularFreelance(uid, ano),
        ]);
        if (error) return erro(error.message);
        const regs = ((data ?? []) as Record<string, unknown>[])
          .slice()
          .sort((a, b) => (inteiro(a.mes) ?? 0) - (inteiro(b.mes) ?? 0))
          .map((r) => ({
            linha: String(r.id),
            dados: rowToSalario(r, freelancePorMes.get(inteiro(r.mes) ?? 1) ?? 0),
          }));
        const resp: RespostaListarSalario = {
          sucesso: true,
          aba,
          tipo: 'SALARIO',
          cabecalhos: ['MÊS', 'SALÁRIO BASE', '13º', 'FÉRIAS', 'AJUDA CUSTO (info)', 'HORA EXTRA (info)', 'OUTROS', 'TICKET', 'FREELANCE', 'TOTAL GANHOS', 'OBSERVAÇÃO'],
          total: regs.reduce((s, r) => s + (r.dados['TOTAL GANHOS'] || 0), 0),
          registros: regs,
        };
        return resp;
      }

      // extras
      const ano = parseInt(aba.replace(/\D/g, ''), 10);
      const tipo = tabela === 'gastos' ? 'gasto' : 'ganho';
      const { data, error } = await supabase
        .from('extras')
        .select('*')
        .eq('ano', ano)
        .eq('tipo', tipo)
        .eq('user_id', uid);
      if (error) return erro(error.message);
      const regs = ((data ?? []) as Record<string, unknown>[]).map((r) => ({
        linha: String(r.id),
        dados: rowToExtra(r),
      }));
      const resp: RespostaListarExtra = {
        sucesso: true,
        aba,
        tipo: 'EXTRAS',
        cabecalhos: ['MÊS', 'CATEGORIA', 'DESCRIÇÃO', 'VALOR', 'DATA'],
        total: regs.reduce((s, r) => s + (r.dados.VALOR || 0), 0),
        registros: regs,
      };
      return resp;
    },

    // ---- escritas ----
    escrita: async (payload): Promise<RespostaEscrita> => {
      const uid = await getUserId();
      if (!uid) return erro('Faça login.', 'NAO_AUTORIZADO');

      const { acao } = payload;

      if (acao === 'adicionar') {
        const tabela = tabelaDaAba(payload.aba);
        if (!tabela) return erro('Aba inválida.', 'PARAMETRO_AUSENTE');

        if (tabela === 'extras') {
          const ano = parseInt(payload.aba.replace(/\D/g, ''), 10);
          const dados = payload.dados as DadosExtra;
          const colunaAusente = (msg: string) =>
            /column .* does not exist|despesas_cliente|ganhos_pecas|ganhos_servicos|minhas_despesas|cliente/i.test(
              msg,
            );
          const novo = {
            user_id: uid,
            ano,
            mes: mesDeExtra(dados),
            tipo: (payload as { tabela?: string }).tabela === 'gastos' ? 'gasto' : 'ganho',
            categoria: dados.CATEGORIA ?? '',
            descricao: dados.DESCRIÇÃO ?? '',
            valor: num(dados.VALOR) ?? 0,
            data: dados.DATA || null,
            cliente: dados.CLIENTE ?? '',
            despesas_cliente: num(dados.DESPESAS_CLIENTE) ?? 0,
            ganhos_pecas: num(dados.GANHOS_PECAS) ?? 0,
            ganhos_servicos: num(dados.GANHOS_SERVICOS) ?? 0,
            minhas_despesas: num(dados.MINHAS_DESPESAS) ?? 0,
          };
          let { data, error } = await supabase
            .from('extras')
            .insert(novo)
            .select()
            .single();
          // Banco sem as colunas novas (migração 002 ainda não rodada):
          // grava só os campos legados para não perder o lançamento.
          if (error && colunaAusente(error.message)) {
            const legado = { ...novo } as Record<string, unknown>;
            delete legado.cliente;
            delete legado.despesas_cliente;
            delete legado.ganhos_pecas;
            delete legado.ganhos_servicos;
            delete legado.minhas_despesas;
            ({ data, error } = await supabase
              .from('extras')
              .insert(legado)
              .select()
              .single());
          }
          if (error) return erro(error.message);
          const reg = { linha: String(data.id), dados: rowToExtra(data as Record<string, unknown>) };
          return { sucesso: true, aba: payload.aba, linha: reg.linha, gravadas: Object.keys(dados), registro: reg.dados as unknown as LinhaExtra };
        }

        if (tabela === 'salarios') {
          const parsed = parseAba(payload.aba);
          if (!parsed) return erro('Aba inválida.', 'PARAMETRO_AUSENTE');
          const dados = payload.dados as DadosSalario;
          const freelanceMes = (await calcularFreelance(uid, parsed.ano, parsed.mes)).get(parsed.mes) ?? 0;
          const { data, error } = await supabase
            .from('salarios')
            .upsert({
              user_id: uid,
              ano: parsed.ano,
              mes: parsed.mes,
              base: num(dados['SALÁRIO BASE']) ?? 0,
              decimo_terco: num(dados['13º']) ?? 0,
              ferias: num(dados['FÉRIAS']) ?? 0,
              ajuda_custo: num(dados['AJUDA CUSTO (info)']) ?? 0,
              hora_extra: num(dados['HORA EXTRA (info)']) ?? 0,
              outros: num(dados.OUTROS) ?? 0,
              ticket: num(dados.TICKET) ?? 0,
              freelance: freelanceMes,
              observacao: dados.OBSERVAÇÃO ?? '',
            }, { onConflict: 'user_id,ano,mes' })
            .select()
            .single();
          if (error) return erro(error.message);
          const reg = { linha: String(data.id), dados: rowToSalario(data as Record<string, unknown>, freelanceMes) };
          return { sucesso: true, aba: payload.aba, linha: reg.linha, gravadas: Object.keys(dados), registro: reg.dados as unknown as LinhaSalario };
        }

        // lancamentos
        const parsed = parseAba(payload.aba);
        if (!parsed) return erro('Aba inválida.', 'PARAMETRO_AUSENTE');
        const dados = payload.dados as DadosMensais;
        const lote = (payload as { lote?: { tipo: 'recorrente' | 'parcela'; total: number } }).lote;
        const grupoTotal = lote && lote.total > 1 ? Math.min(Math.max(Math.floor(lote.total), 2), 60) : 0;

        const baseObs = String(dados.OBSERVAÇÃO ?? '').trim();
        const dataBase = String(dados.DATA ?? '');
        const mkData = (ano: number, mes: number) => {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dataBase)) return dataBase || null;
          const dia = Math.min(parseInt(dataBase.slice(8, 10), 10) || 1, 28);
          return `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
        };

        if (grupoTotal > 0) {
          const grupoId = (globalThis.crypto?.randomUUID?.() ?? `grp-${Date.now()}-${Math.random().toString(16).slice(2)}`);
          const linhas: Record<string, unknown>[] = [];
          for (let i = 0; i < grupoTotal; i++) {
            const mAbs = (parsed.mes - 1) + i;
            const anoI = parsed.ano + Math.floor(mAbs / 12);
            const mesI = (mAbs % 12) + 1;
            const obs = lote!.tipo === 'parcela'
              ? (baseObs ? `${baseObs} ${i + 1}/${grupoTotal}` : `${i + 1}/${grupoTotal}`)
              : baseObs;
            linhas.push({
              user_id: uid,
              ano: anoI,
              mes: mesI,
              categoria: dados.CATEGORIA ?? '',
              valor: num(dados.VALOR) ?? 0,
              descricao: dados.DESCRIÇÃO ?? '',
              forma_pgt: dados['FORMA DE PGTO'] ?? '',
              tipo: dados.TIPO ?? '',
              quem_paga: dados['QUEM PAGA'] ?? '',
              data: mkData(anoI, mesI),
              observacao: obs,
              grupo_id: grupoId,
              grupo_tipo: lote!.tipo,
              grupo_indice: i + 1,
              grupo_total: grupoTotal,
            });
          }
          let { data, error } = await supabase.from('lancamentos').insert(linhas).select();
          // fallback se colunas de grupo não existirem ainda
          if (error && /grupo_id|grupo_tipo|grupo_indice|grupo_total|column .* does not exist/i.test(error.message)) {
            const legado = linhas.map((l) => {
              const c = { ...l }; delete c.grupo_id; delete c.grupo_tipo; delete c.grupo_indice; delete c.grupo_total; return c;
            });
            ({ data, error } = await supabase.from('lancamentos').insert(legado).select());
          }
          if (error) return erro(error.message);
          const regs = ((data ?? []) as Record<string, unknown>[]).map((r) => ({ linha: String(r.id), dados: rowToLancamento(r) }));
          return { sucesso: true, aba: payload.aba, linha: regs[0]?.linha ?? '', gravadas: Object.keys(dados), registro: regs[0]?.dados as unknown as LancamentoMensal, registros: regs } as unknown as RespostaEscrita;
        }

        const { data, error } = await supabase
          .from('lancamentos')
          .insert({
            user_id: uid,
            ano: parsed.ano,
            mes: parsed.mes,
            categoria: dados.CATEGORIA ?? '',
            valor: num(dados.VALOR) ?? 0,
            descricao: dados.DESCRIÇÃO ?? '',
            forma_pgt: dados['FORMA DE PGTO'] ?? '',
            tipo: dados.TIPO ?? '',
            quem_paga: dados['QUEM PAGA'] ?? '',
            data: dados.DATA || null,
            observacao: dados.OBSERVAÇÃO ?? '',
            ...(dados.GRUPO_ID ? { grupo_id: dados.GRUPO_ID, grupo_tipo: dados.GRUPO_TIPO, grupo_indice: dados.GRUPO_INDICE, grupo_total: dados.GRUPO_TOTAL } : {}),
          })
          .select()
          .single();
        if (error && /grupo_id|grupo_tipo|grupo_indice|grupo_total|column .* does not exist/i.test(error.message)) {
          const legado = {
            user_id: uid, ano: parsed.ano, mes: parsed.mes,
            categoria: dados.CATEGORIA ?? '', valor: num(dados.VALOR) ?? 0,
            descricao: dados.DESCRIÇÃO ?? '', forma_pgt: dados['FORMA DE PGTO'] ?? '',
            tipo: dados.TIPO ?? '', quem_paga: dados['QUEM PAGA'] ?? '',
            data: dados.DATA || null, observacao: dados.OBSERVAÇÃO ?? '',
          };
          const retry = await supabase.from('lancamentos').insert(legado).select().single();
          if (retry.error) return erro(retry.error.message);
          const reg = { linha: String(retry.data.id), dados: rowToLancamento(retry.data as Record<string, unknown>) };
          return { sucesso: true, aba: payload.aba, linha: reg.linha, gravadas: Object.keys(dados), registro: reg.dados as unknown as LancamentoMensal };
        }
        if (error) return erro(error.message);
        const reg = { linha: String(data.id), dados: rowToLancamento(data as Record<string, unknown>) };
        return { sucesso: true, aba: payload.aba, linha: reg.linha, gravadas: Object.keys(dados), registro: reg.dados as unknown as LancamentoMensal };
      }

      if (acao === 'editar') {
        const tabela = tabelaDaAba(payload.aba);
        if (!tabela) return erro('Aba inválida.', 'PARAMETRO_AUSENTE');

        if (tabela === 'extras') {
          const dados = payload.dados as DadosExtra;
          const colunaAusente = (msg: string) =>
            /column .* does not exist|despesas_cliente|ganhos_pecas|ganhos_servicos|minhas_despesas|cliente/i.test(
              msg,
            );
          const atualizacao = {
            mes: mesDeExtra(dados),
            categoria: dados.CATEGORIA ?? '',
            descricao: dados.DESCRIÇÃO ?? '',
            valor: num(dados.VALOR) ?? 0,
            data: dados.DATA || null,
            cliente: dados.CLIENTE ?? '',
            despesas_cliente: num(dados.DESPESAS_CLIENTE) ?? 0,
            ganhos_pecas: num(dados.GANHOS_PECAS) ?? 0,
            ganhos_servicos: num(dados.GANHOS_SERVICOS) ?? 0,
            minhas_despesas: num(dados.MINHAS_DESPESAS) ?? 0,
          };
          let { data, error } = await supabase
            .from('extras')
            .update(atualizacao)
            .eq('id', payload.linha)
            .select()
            .single();
          if (error && colunaAusente(error.message)) {
            const legado = { ...atualizacao } as Record<string, unknown>;
            delete legado.cliente;
            delete legado.despesas_cliente;
            delete legado.ganhos_pecas;
            delete legado.ganhos_servicos;
            delete legado.minhas_despesas;
            ({ data, error } = await supabase
              .from('extras')
              .update(legado)
              .eq('id', payload.linha)
              .select()
              .single());
          }
          if (error) return erro(error.message);
          const reg = { linha: String(data.id), dados: rowToExtra(data as Record<string, unknown>) };
          return { sucesso: true, aba: payload.aba, linha: reg.linha, alteradas: Object.keys(dados), registro: reg.dados as unknown as LinhaExtra };
        }

        if (tabela === 'salarios') {
          const dados = payload.dados as DadosSalario;
          const { data, error } = await supabase
            .from('salarios')
            .update({
              base: num(dados['SALÁRIO BASE']) ?? 0,
              decimo_terco: num(dados['13º']) ?? 0,
              ferias: num(dados['FÉRIAS']) ?? 0,
              ajuda_custo: num(dados['AJUDA CUSTO (info)']) ?? 0,
              hora_extra: num(dados['HORA EXTRA (info)']) ?? 0,
              outros: num(dados.OUTROS) ?? 0,
              ticket: num(dados.TICKET) ?? 0,
              observacao: dados.OBSERVAÇÃO ?? '',
            })
            .eq('id', payload.linha)
            .select()
            .single();
          if (error) return erro(error.message);
          // FREELANCE é calculado a partir dos extras ganhos do mês
          const row = data as Record<string, unknown>;
          const anoSal = inteiro(row.ano) ?? 0;
          const mesSal = inteiro(row.mes) ?? 1;
          const freelanceMes =
            (await calcularFreelance(uid, anoSal, mesSal)).get(mesSal) ?? 0;
          const { error: errFree } = await supabase
            .from('salarios')
            .update({ freelance: freelanceMes })
            .eq('id', payload.linha);
          if (errFree) return erro(errFree.message);
          const reg = { linha: String(data.id), dados: rowToSalario(row, freelanceMes) };
          return { sucesso: true, aba: payload.aba, linha: reg.linha, alteradas: Object.keys(dados), registro: reg.dados as unknown as LinhaSalario };
        }

        const dados = payload.dados as DadosMensais;
        const atualizacao: Record<string, unknown> = {
          categoria: dados.CATEGORIA ?? '',
          valor: num(dados.VALOR) ?? 0,
          descricao: dados.DESCRIÇÃO ?? '',
          forma_pgt: dados['FORMA DE PGTO'] ?? '',
          tipo: dados.TIPO ?? '',
          quem_paga: dados['QUEM PAGA'] ?? '',
          data: dados.DATA || null,
          observacao: dados.OBSERVAÇÃO ?? '',
        };
        if (dados.GRUPO_ID !== undefined) atualizacao.grupo_id = dados.GRUPO_ID || null;
        if (dados.GRUPO_TIPO !== undefined) atualizacao.grupo_tipo = dados.GRUPO_TIPO || null;
        if (dados.GRUPO_INDICE !== undefined) atualizacao.grupo_indice = dados.GRUPO_INDICE ?? null;
        if (dados.GRUPO_TOTAL !== undefined) atualizacao.grupo_total = dados.GRUPO_TOTAL ?? null;
        let { data, error } = await supabase
          .from('lancamentos')
          .update(atualizacao)
          .eq('id', payload.linha)
          .select()
          .single();
        if (error && /grupo_id|grupo_tipo|grupo_indice|grupo_total|column .* does not exist/i.test(error.message)) {
          delete atualizacao.grupo_id; delete atualizacao.grupo_tipo; delete atualizacao.grupo_indice; delete atualizacao.grupo_total;
          ({ data, error } = await supabase.from('lancamentos').update(atualizacao).eq('id', payload.linha).select().single());
        }
        if (error) return erro(error.message);
        const reg = { linha: String(data.id), dados: rowToLancamento(data as Record<string, unknown>) };
        return { sucesso: true, aba: payload.aba, linha: reg.linha, alteradas: Object.keys(dados), registro: reg.dados as unknown as LancamentoMensal };
      }

      if (acao === 'remover') {
        const tabela = tabelaDaAba(payload.aba) ?? 'lancamentos';
        const { error } = await supabase.from(tabela).delete().eq('id', payload.linha);
        if (error) return erro(error.message);
        return { sucesso: true, aba: payload.aba, linha: payload.linha, removido: true };
      }

      if (acao === 'removerAno') {
        const ano = (payload as { ano: number }).ano;

        // 1) Apaga APENAS registros vinculados ao ano (nunca afeta outros anos)
        const r1 = await supabase.from('lancamentos').delete().eq('user_id', uid).eq('ano', ano);
        if (r1.error) return erro(r1.error.message);
        const r2 = await supabase.from('salarios').delete().eq('user_id', uid).eq('ano', ano);
        if (r2.error) return erro(r2.error.message);
        const r3 = await supabase.from('extras').delete().eq('user_id', uid).eq('ano', ano);
        if (r3.error) return erro(r3.error.message);
        const r4 = await supabase.from('anos').delete().eq('user_id', uid).eq('ano', ano);
        if (r4.error) return erro(r4.error.message);

        // 2) Limpa entradas de resumo/saldo do ano dentro do config do perfil.
        //    Sem `profiles.config` no banco, apenas avisa no console e segue.
        const { data: prof, error: profErr } = await supabase
          .from('profiles')
          .select('config')
          .eq('id', uid)
          .maybeSingle();

        if (profErr) {
          console.warn('[excluirAno] profiles.config indisponível, ignorado:', profErr.message);
        } else if (prof) {
          const config = (prof.config ?? {}) as Record<string, unknown>;

          const saldoAtual = (config.saldoInicial as Record<string, number> | undefined) ?? {};
          const novoSaldo: Record<string, number> = {};
          for (const [k, v] of Object.entries(saldoAtual)) {
            if (k !== String(ano)) novoSaldo[k] = v;
          }

          const resumoAtual =
            (config.resumoMes as
              | Record<string, { despesas: number | null; recebidoLivia: number | null }>
              | undefined) ?? {};
          const sufixo = `${ano}-`;
          const novoResumo: Record<string, { despesas: number | null; recebidoLivia: number | null }> = {};
          for (const [k, v] of Object.entries(resumoAtual)) {
            if (!k.startsWith(sufixo)) novoResumo[k] = v;
          }

          const { error: confErr } = await supabase
            .from('profiles')
            .upsert(
              {
                id: uid,
                config: { ...config, saldoInicial: novoSaldo, resumoMes: novoResumo },
              },
              { onConflict: 'id' },
            );
          if (confErr) {
            console.warn('[excluirAno] não foi possível limpar config:', confErr.message);
          }
        }

        return { sucesso: true, ano };
      }

      if (acao === 'criarAno') {
        const ano = (payload as { ano: number }).ano;
        const { error } = await supabase
          .from('anos')
          .upsert({ user_id: uid, ano }, { onConflict: 'user_id,ano' });
        if (error) return erro(error.message);

        // Cria as 12 linhas da aba "Salário YYYY" (mesma estrutura da planilha)
        const linhasSalario = Array.from({ length: 12 }, (_, i) => ({
          user_id: uid,
          ano,
          mes: i + 1,
          base: 0,
          decimo_terco: 0,
          ferias: 0,
          ajuda_custo: 0,
          hora_extra: 0,
          outros: 0,
          ticket: 0,
          freelance: 0,
          observacao: '',
        }));
        const { error: errSal } = await supabase
          .from('salarios')
          .upsert(linhasSalario, { onConflict: 'user_id,ano,mes', ignoreDuplicates: true });
        if (errSal) return erro(errSal.message);

        const criadas = [
          ...MESES.map((m) => nomeAba(MESES.indexOf(m) + 1, ano)),
          `Salário ${ano}`,
          `Extras ${ano}`,
        ];
        return {
          sucesso: true,
          ano,
          criadas,
          puladasJaExistiam: [],
          aviso: null,
        };
      }

      if (acao === 'atualizarDashboard') {
        const ano = (payload as { ano: number }).ano;
        return { sucesso: true, aba: 'Dashboard', ano, totalGeral: 0, categorias: 0 };
      }

      return erro('Ação desconhecida.', 'ACAO_INVALIDA');
    },

    // ---- cache ----
    cacheCarregar: async (): Promise<CachePersistido | null> =>
      lerCache<CachePersistido>(CACHE_KEY),
    cacheSalvar: async (cache: CachePersistido): Promise<void> => {
      gravarCache(CACHE_KEY, cache);
    },

    // ---- dados locais (cache local) ----
    localCarregar: async (): Promise<DadosLocais | null> =>
      lerCache<DadosLocais>(LOCAL_KEY),
    localSalvar: async (dados: DadosLocais): Promise<void> => {
      gravarCache(LOCAL_KEY, dados);
    },

    // ---- proxy: CADA ação real usada por `servicoApi` (services/api.ts) ----
    // O renderer nunca chama as leituras/escritas direto pelo contrato: ele
    // envelopa tudo em `proxy` com `acao_real` (mesma assinatura da versão
    // desktop, que despacha no Auth.gs). Aqui despachamos para as operações
    // do próprio adaptador.
    proxy: async (payload: Record<string, unknown>): Promise<unknown> => {
      const acaoReal = payload.acao_real as string;

      const dadosLocaisCompleto = async (): Promise<unknown> => {
        const uid = await getUserId();
        if (!uid) return erro('Faça login.', 'NAO_AUTORIZADO');
        const [profRes, heRes, ferRes, manRes] = await Promise.all([
          supabase.from('profiles').select('config').eq('id', uid).maybeSingle(),
          supabase.from('horas_extras').select('*').eq('user_id', uid),
          supabase.from('ferias').select('*').eq('user_id', uid),
          supabase.from('manutencao').select('*').eq('user_id', uid),
        ]);
        // A coluna pode não existir — apenas usa objeto vazio.
        const profCfg =
          !profRes.error && profRes.data
            ? (profRes.data as { config?: unknown }).config
            : undefined;
        if (heRes.error) return erro(heRes.error.message);
        if (ferRes.error) return erro(ferRes.error.message);
        if (manRes.error) return erro(manRes.error.message);

        const config = (profCfg as ConfigLocal | null) ?? { salarioBruto: 0, kmAtual: 0, saldoInicial: {}, resumoMes: {} };
        const dados: DadosLocais = {
          versao: 1,
          salvoEm: Date.now(),
          config,
          horasExtras: ((heRes.data ?? []) as Record<string, unknown>[]).map(rowToHoraExtra),
          ferias: ((ferRes.data ?? []) as Record<string, unknown>[]).map(rowToFerias),
          manutencoes: ((manRes.data ?? []) as Record<string, unknown>[]).map(rowToManutencao),
        };
        return { sucesso: true, dados, salvoEm: dados.salvoEm };
      };

      const salvarDadosLocais = async (dados: DadosLocais): Promise<unknown> => {
        const uid = await getUserId();
        if (!uid) return erro('Faça login.', 'NAO_AUTORIZADO');

        // Upsert parcial: não falha quando `profiles.config` não existe (apenas loga).
        const tentativaEscrita = await supabase
          .from('profiles')
          .upsert({ id: uid, config: dados.config }, { onConflict: 'id' });
        if (tentativaEscrita.error) {
          console.warn(
            '[salvarDadosLocais] profiles.config indisponível, mantendo dados no localStorage do dispositivo:',
            tentativaEscrita.error.message,
          );
        }

        await supabase.from('horas_extras').delete().eq('user_id', uid);
        await supabase.from('ferias').delete().eq('user_id', uid);
        await supabase.from('manutencao').delete().eq('user_id', uid);

        const heRows = dados.horasExtras.map((h) => ({
          user_id: uid,
          data: h.data || null,
          entrada: h.chegada || null,
          almoco_inicio: h.almocoInicio || null,
          almoco_fim: h.almocoFim || null,
          saida: h.saidaEmpresa || null,
          fim_plantao: h.fimPlantao || null,
        }));
        const ferRows = dados.ferias.map((f) => ({
          user_id: uid,
          periodo: f.periodo,
          inicio: f.inicio || null,
          fim: f.fim || null,
          dias: f.diasRetirados,
          dias_vendidos: f.diasVendidos ?? 0,
          valor_recebido: 0,
          status: 'Registrado',
          observacao: f.observacao || '',
        }));
        const manRows = dados.manutencoes.map((m) => ({
          user_id: uid,
          veiculo: 'C4',
          item: m.descricao,
          data: m.data || null,
          km: m.km ?? null,
          valor: m.valor,
          mecanico: m.mecanico || '',
          observacao: m.lojaPecas || '',
          // Intervalos de revisão: SEM gravar prox_data/prox_km, a leitura
          // (rowToManutencao) zera intervaloDataMeses/intervaloKm e tudo
          // volta como URGENTE a cada sincronização.
          prox_data: m.data ? addMeses(m.data, m.intervaloDataMeses ?? 0) : null,
          prox_km: m.km != null && m.intervaloKm != null ? Math.round(m.km + m.intervaloKm) : null,
        }));

        if (heRows.length) {
          const { error } = await supabase.from('horas_extras').insert(heRows);
          if (error) {
            // Coluna fim_plantao ausente (migração 006 não rodada)
            if (/fim_plantao|column .* does not exist/i.test(error.message)) {
              return erro(
                'Sua base precisa da migração sql/006-horas-fim-plantao.sql (coluna fim_plantao na tabela horas_extras). Rode-a no SQL Editor do Supabase. Seus dados foram preservados localmente.',
              );
            }
            return erro(error.message);
          }
        }
        if (ferRows.length) {
          const { error } = await supabase.from('ferias').insert(ferRows);
          if (error) {
            // Coluna dias_vendidos ausente (migração 005 não rodada): não
            // apaga nem altera nada; avisa com a solução exata.
            if (/dias_vendidos|column .* does not exist/i.test(error.message)) {
              return erro(
                'Sua base precisa da migração sql/005-ferias-vendidos.sql (coluna dias_vendidos na tabela ferias). Rode-a no SQL Editor do Supabase. Seus dados de férias foram preservados localmente.',
              );
            }
            return erro(error.message);
          }
        }
        if (manRows.length) {
          const { error } = await supabase.from('manutencao').insert(manRows);
          if (error) return erro(error.message);
        }

        return { sucesso: true, salvoEm: Date.now() };
      };

      switch (acaoReal) {
        // ---- leituras ----
        case 'abas':
          return api.getAbas();
        case 'ano':
          return api.getAno(inteiro(payload.ano) ?? 0);
        case 'dashboard':
          return api.getDashboard(
            inteiro(payload.ano) ?? 0,
            typeof payload.agrupar === 'string' ? payload.agrupar : undefined,
          );
        case 'listas':
          return api.getListas();
        case 'listar':
          return api.listar(
            String(payload.aba ?? ''),
            payload.tabela as 'ganhos' | 'gastos' | undefined,
          );

        // ---- escritas ----
        case 'adicionar':
        case 'editar':
        case 'remover':
        case 'criarAno':
        case 'removerAno':
        case 'atualizarDashboard': {
          const resto = { ...payload };
          delete resto.acao;
          delete resto.acao_real;
          delete resto.token;
          return api.escrita({ ...resto, acao: acaoReal } as unknown as PayloadEscrita);
        }

        // ---- dados locais (horas extras / férias / manutenção / config) ----
        case 'dadosLocais':
          return dadosLocaisCompleto();
        case 'salvarDadosLocais':
          return salvarDadosLocais(payload.dados as DadosLocais);

        // ---- lembretes ----
        case 'lembretes':
          return opListarLembretes();
        case 'statusLembretes':
          return opStatusLembretes();
        case 'adicionarLembrete':
          return opAdicionarLembrete(payload.dados as DadosLembrete);
        case 'editarLembrete':
          return opEditarLembrete(String(payload.id), payload.dados as DadosLembrete);
        case 'removerLembrete':
          return opRemoverLembrete(String(payload.id));
        case 'testarLembrete': {
          const resposta: RespostaTestarLembrete = {
            sucesso: true,
            mensagem:
              'O SaaS não envia e-mails de lembrete (isso era feito pelo Google Apps Script). O lembrete fica salvo no banco e aparece na lista.',
          };
          return resposta;
        }
        case 'instalarLembretes': {
          const resposta: RespostaInstalarLembretes = {
            sucesso: true,
            mensagem: 'Nenhum gatilho a instalar no SaaS — os lembretes ficam salvos no banco.',
            fuso: 'America/Sao_Paulo',
            gatilhosAnterioresRemovidos: 0,
          };
          return resposta;
        }

        default:
          return erro(`Ação desconhecida: ${acaoReal}`, 'ACAO_INVALIDA');
      }
    },

    // ---- diagnóstico ----
    configResumo: async (): Promise<{ baseUrl: string; temChave: boolean }> => {
      const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
      return { baseUrl: url ?? '', temChave: true };
    },
  };

  return api;
}

export default criarApiSupabase;
