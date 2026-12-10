/**
 * Store principal — CACHE POR ANO (regra de ouro do app).
 *
 * - Uma única chamada `acao=ano` por ano; tudo o mais lê deste cache.
 * - Nenhum fetch ao montar abas: a troca de área é sempre instantânea.
 * - stale-while-revalidate: cache exibido na hora, requisição em segundo plano.
 * - Escritas são OTIMISTAS: estado local muda na hora; falha reverte + toast.
 * - O cache é persistido em disco pelo processo main (debounce).
 */
import { create } from 'zustand';
import type {
  DadosExtra,
  DadosMensais,
  DadosSalario,
  LancamentoMensal,
  LinhaExtra,
  MesSnapshot,
  PayloadEscrita,
  Registro,
  SiglaMes,
  SnapshotAno,
} from '@/types/api-types';
import type { CachePersistido, RespostaEscrita } from '@/types/api-electron';
import { arredondar2 } from '@/lib/formatar';
import { SIGLAS, siglaDeAba, nomeAbaMensal, NOMES_MESES } from '@/lib/meses';
import { addMeses } from '@/lib/calculos';
import { detectarParcela, observacaoAposDuplicar, avancarParcela } from '@/lib/parcelas';
import { msgDeErro, servicoApi } from '@/services/api';
import { useStoreAuth } from './storeAuth';
import { useStoreUI } from './storeUI';

type SalarioSnapshot = NonNullable<SnapshotAno['salario']>;
type ExtrasSnapshot = NonNullable<SnapshotAno['extras']>;
type TabelaExtra = 'ganhos' | 'gastos';
type RespostaSucesso = RespostaEscrita & { sucesso: true };

export interface EstadoAno {
  /** true assim que o cache em disco (ou a 1ª busca) for processado. */
  pronto: boolean;
  /** true APENAS quando não há nada a mostrar (1ª abertura sem cache / ano sem dados). */
  carregando: boolean;
  /** Revalidações em andamento (SWR) — indicador sutil, nunca bloqueia. */
  revalidacoes: number;
  /** Último erro de rede/API (mantém a UI utilizável). */
  erro: string | null;
  /** Escritas em voo (para o indicador de sincronização). */
  escritasPendentes: number;

  anos: number[];
  anoSelecionado: number | null;
  snapshots: Record<number, SnapshotAno>;
  atualizadoEm: Record<number, number>;
  listas: Record<string, string[]> | null;

  inicializar(): Promise<void>;
  /** Chamado após o login: busca anos e revalida o ano selecionado. */
  iniciarDados(): Promise<void>;
  selecionarAno(ano: number): Promise<void>;
  revalidar(ano?: number): Promise<void>;
  atualizarAnos(): Promise<void>;

  adicionarLancamento(
    ano: number,
    aba: string,
    dados: DadosMensais,
    lote?: { tipo: 'recorrente' | 'parcela'; total: number },
  ): Promise<number | string | null>;
  editarLancamento(
    ano: number,
    aba: string,
    linha: number | string,
    dados: DadosMensais,
    /** Recorrência: aplica a edição nos N meses seguintes (0 = só este mês). */
    mesesRecorrencia?: number,
  ): Promise<boolean>;
  removerLancamento(ano: number, aba: string, linha: number | string): Promise<boolean>;
  /**
   * Duplica um lançamento do mês em foco para o mês seguinte: mesmo conteúdo;
   * a DATA avança 1 mês (mesmo dia); a OBSERVAÇÃO tem a parcela incrementada
   * em 1 ("7/12" → "8/12"). Na última parcela ("12/12") não duplica.
   */
  duplicarLancamento(ano: number, aba: string, linha: number | string): Promise<boolean>;

  editarSalario(ano: number, linha: number | string, dados: DadosSalario): Promise<boolean>;

  adicionarExtra(ano: number, tabela: TabelaExtra, dados: DadosExtra): Promise<boolean>;
  editarExtra(
    ano: number,
    tabela: TabelaExtra,
    linha: number | string,
    dados: DadosExtra,
  ): Promise<boolean>;
  removerExtra(ano: number, tabela: TabelaExtra, linha: number | string): Promise<boolean>;

  criarNovoAno(ano: number): Promise<boolean>;
  excluirAno(ano: number): Promise<boolean>;
  gerarDashboard(ano: number): Promise<boolean>;
}

// ---------------------------------------------------------------------------
//  utilitários locais
// ---------------------------------------------------------------------------
let jaIniciou = false;
let timerPersistencia: ReturnType<typeof setTimeout> | null = null;

const ui = () => useStoreUI.getState();

function clonar<T>(valor: T): T {
  return JSON.parse(JSON.stringify(valor)) as T;
}

/**
 * Ano pré-selecionado no primeiro acesso. Prefere o ano corrente (se houver
 * na base); só usa o último ano como fallback. Evita cair num ano vazio
 * criado pelo usuário (ex.: 2027 criado antecipadamente).
 */
function anoPadrao(anos: number[]): number | null {
  if (!anos.length) return null;
  const anoAtual = new Date().getFullYear();
  return anos.includes(anoAtual) ? anoAtual : anos[anos.length - 1];
}

function persistir(): void {
  if (timerPersistencia) clearTimeout(timerPersistencia);
  timerPersistencia = setTimeout(() => {
    timerPersistencia = null;
    const s = useStoreAno.getState();
    const cache: CachePersistido = {
      versao: 1,
      salvoEm: Date.now(),
      anoSelecionado: s.anoSelecionado,
      anos: s.anos,
      snapshots: s.snapshots,
      atualizadoEm: s.atualizadoEm,
      listas: s.listas,
    };
    void servicoApi.cacheSalvar(cache);
  }, 900);
}

/** Aplica uma transformação em um mês específico do cache. */
function patchMes(ano: number, sigla: SiglaMes, fn: (m: MesSnapshot) => MesSnapshot): void {
  useStoreAno.setState((estado) => {
    const snapshot = estado.snapshots[ano];
    const mes = snapshot?.meses[sigla];
    if (!snapshot || !mes) return estado;
    return {
      snapshots: {
        ...estado.snapshots,
        [ano]: { ...snapshot, meses: { ...snapshot.meses, [sigla]: fn(mes) } },
      },
    };
  });
}

function restaurarMes(ano: number, sigla: SiglaMes, anterior: MesSnapshot | null): void {
  useStoreAno.setState((estado) => {
    const snapshot = estado.snapshots[ano];
    if (!snapshot) return estado;
    return {
      snapshots: {
        ...estado.snapshots,
        [ano]: { ...snapshot, meses: { ...snapshot.meses, [sigla]: anterior } },
      },
    };
  });
}

function patchSalario(ano: number, fn: (s: SalarioSnapshot) => SalarioSnapshot): void {
  useStoreAno.setState((estado) => {
    const snapshot = estado.snapshots[ano];
    if (!snapshot?.salario) return estado;
    return {
      snapshots: {
        ...estado.snapshots,
        [ano]: { ...snapshot, salario: fn(snapshot.salario) },
      },
    };
  });
}

function restaurarSalario(ano: number, anterior: SalarioSnapshot | null): void {
  useStoreAno.setState((estado) => {
    const snapshot = estado.snapshots[ano];
    if (!snapshot) return estado;
    return { snapshots: { ...estado.snapshots, [ano]: { ...snapshot, salario: anterior } } };
  });
}

function patchExtras(
  ano: number,
  tabela: TabelaExtra,
  fn: (registros: Registro<LinhaExtra>[]) => Registro<LinhaExtra>[],
): void {
  useStoreAno.setState((estado) => {
    const snapshot = estado.snapshots[ano];
    if (!snapshot?.extras) return estado;
    return {
      snapshots: {
        ...estado.snapshots,
        [ano]: {
          ...snapshot,
          extras: { ...snapshot.extras, [tabela]: fn(snapshot.extras[tabela]) },
        },
      },
    };
  });
}

function restaurarExtras(ano: number, anterior: ExtrasSnapshot | null): void {
  useStoreAno.setState((estado) => {
    const snapshot = estado.snapshots[ano];
    if (!snapshot) return estado;
    return { snapshots: { ...estado.snapshots, [ano]: { ...snapshot, extras: anterior } } };
  });
}

/**
 * Recalcula o FREELANCE e os totais de CADA mês na aba Salário a partir
 * dos extras GANHOS do snapshot (soma dos totais de Serviços por mês).
 * Chamado após qualquer escrita em extras, para a aba Salário refletir
 * na hora — sem esperar novo fetch.
 */
function recalcularFreelanceNosSalarios(ano: number): void {
  useStoreAno.setState((estado) => {
    const snapshot = estado.snapshots[ano];
    if (!snapshot?.salario) return estado;

    const porMes = new Map<number, number>(); // mês (1-12) → R$
    for (const reg of snapshot.extras?.ganhos ?? []) {
      const data = reg.dados.DATA ?? '';
      const mNum = /^\d{4}-(\d{2})-\d{2}$/.exec(data)?.[1];
      let m = mNum ? Number(mNum) : SIGLAS.indexOf(reg.dados['MÊS']) + 1;
      if (!m || m < 1 || m > 12) m = 1;
      const valor = Number(reg.dados.VALOR) || 0;
      porMes.set(m, arredondar2((porMes.get(m) ?? 0) + valor));
    }

    return {
      snapshots: {
        ...estado.snapshots,
        [ano]: {
          ...snapshot,
          salario: {
            ...snapshot.salario,
            registros: snapshot.salario.registros.map((r) => {
              const idx = SIGLAS.indexOf(r.dados['MÊS']) + 1;
              const freelance = arredondar2(porMes.get(idx > 0 ? idx : 1) ?? 0);
              const totalGanhos = arredondar2(
                (Number(r.dados['SALÁRIO BASE']) || 0) +
                  (Number(r.dados['13º']) || 0) +
                  (Number(r.dados['FÉRIAS']) || 0) +
                  (Number(r.dados['OUTROS']) || 0) +
                  freelance,
              );
              return {
                ...r,
                dados: {
                  ...r.dados,
                  FREELANCE: freelance,
                  'TOTAL GANHOS': totalGanhos,
                },
              };
            }),
          },
        },
      },
    };
  });
}

interface OpcaoEscrita {
  ano: number;
  payload: PayloadEscrita;
  /** Muda o estado local NA HORA. */
  otimizar(): void;
  /** Reverte ao estado anterior em caso de falha. */
  reverter(): void;
  aposSucesso?(resposta: RespostaSucesso): void;
  mensagemSucesso?: string;
}

/**
 * Guard de reentrância: evita que um duplo clique dispare duas escritas
 * idênticas (ex.: dois lançamentos, dois extras, ano duplicado).
 * A chave usa aba + ação + conteúdo do payload, então escritas realmente
 * diferentes continuam livres para rodar em paralelo.
 */
const escritasEmVoo = new Set<string>();
const revalidacoesEmVoo = new Set<number>();
function chaveEscrita(payload: PayloadEscrita): string {
  return JSON.stringify(payload);
}

/** Executa uma escrita com atualização otimista + rollback + toast. */
async function executarEscrita(op: OpcaoEscrita): Promise<boolean> {
  const chave = chaveEscrita(op.payload);
  if (escritasEmVoo.has(chave)) return false;
  escritasEmVoo.add(chave);
  useStoreAno.setState({ escritasPendentes: useStoreAno.getState().escritasPendentes + 1 });
  op.otimizar();
  try {
    const resposta = await servicoApi.escrita(op.payload);
    op.aposSucesso?.(resposta);
    if (op.mensagemSucesso) ui().toast('sucesso', op.mensagemSucesso);
    persistir();
    return true;
  } catch (e) {
    op.reverter();
    ui().toast('erro', msgDeErro(e));
    // reconcilia o cache com a API em segundo plano
    void useStoreAno.getState().revalidar(op.ano);
    return false;
  } finally {
    escritasEmVoo.delete(chave);
    const atual = useStoreAno.getState().escritasPendentes;
    useStoreAno.setState({ escritasPendentes: Math.max(0, atual - 1) });
  }
}

async function carregarListas(silencioso: boolean): Promise<void> {
  try {
    const resposta = await servicoApi.getListas();
    useStoreAno.setState({ listas: resposta.listas });
    persistir();
  } catch {
    // lista auxiliar: em caso de falha o app usa as constantes LISTAS de api-types
    if (!silencioso) {
      // nada a fazer — selects continuam com as opções embutidas
    }
  }
}

// ---------------------------------------------------------------------------
//  RECORRÊNCIA (edição) — aplica o lançamento nos meses seguintes
// ---------------------------------------------------------------------------
interface ResultadoRecorrencia {
  atualizados: number;
  criados: number;
  ignorados: number;
  ausentes: number;
  falhas: number;
  /** Meses realmente percorridos (parcelas param na última). */
  mesesEfetivos: number;
  anos: number[];
}

/** Compara descrições sem diferenciar maiúsculas/espaços. */
function chaveDescricao(texto: string | null | undefined): string {
  return (texto ?? '').trim().toLowerCase();
}

/** Snapshot do ano — usa o cache e, se ainda não existir, busca na API. */
async function snapshotDoAno(ano: number): Promise<SnapshotAno | null> {
  const existente = useStoreAno.getState().snapshots[ano];
  if (existente) return existente;
  try {
    const snapshot = await servicoApi.getAno(ano);
    useStoreAno.setState((estado) => ({
      snapshots: { ...estado.snapshots, [ano]: snapshot },
      atualizadoEm: { ...estado.atualizadoEm, [ano]: Date.now() },
    }));
    return snapshot;
  } catch {
    return null;
  }
}

/**
 * Aplica `dados` nos N meses seguintes ao mês da aba.
 * - "Mesmo lançamento" = mesma DESCRIÇÃO (sem caixa/espaços).
 * - Já existe no mês → atualiza (preservando a DATA própria da linha).
 * - Não existe → cria com a DATA deslocada N meses.
 * - Se a origem for parcelada ("9/12"), a observação avança 10/12, 11/12...
 *   e a propagação para na última parcela; linhas parceladas já existentes
 *   nos meses seguintes são preservadas.
 * Usa apenas as ações já suportadas pela API (editar/adicionar).
 */
async function propagarRecorrencia(
  anoBase: number,
  abaBase: string,
  dados: DadosMensais,
  meses: number,
  grupoId: string,
  descricoes: (string | null | undefined)[],
): Promise<ResultadoRecorrencia> {
  const parcelaBase = detectarParcela(dados.OBSERVAÇÃO);
  const limite = parcelaBase
    ? Math.min(meses, Math.max(0, parcelaBase.total - parcelaBase.atual))
    : meses;

  const resultado: ResultadoRecorrencia = {
    atualizados: 0,
    criados: 0,
    ignorados: 0,
    ausentes: 0,
    falhas: 0,
    mesesEfetivos: limite,
    anos: [anoBase],
  };

  const baseMes = SIGLAS.indexOf(siglaDeAba(abaBase)) + 1;
  // Aceita a descrição nova e a antiga: renomear não deve duplicar o mês.
  const chaves = new Set(descricoes.map(chaveDescricao).filter(Boolean));
  if (chaves.size === 0) return resultado;

  const grupoDoMes = (i: number): DadosMensais =>
    parcelaBase
      ? {
          GRUPO_ID: grupoId,
          GRUPO_TIPO: 'parcela',
          GRUPO_INDICE: parcelaBase.atual + i,
          GRUPO_TOTAL: parcelaBase.total,
        }
      : {
          GRUPO_ID: grupoId,
          GRUPO_TIPO: 'recorrente',
          GRUPO_INDICE: i + 1,
          GRUPO_TOTAL: meses + 1,
        };

  for (let i = 1; i <= limite; i++) {
    const absoluto = baseMes - 1 + i;
    const anoAlvo = anoBase + Math.floor(absoluto / 12);
    const mesAlvo = (absoluto % 12) + 1;
    const siglaAlvo = SIGLAS[mesAlvo - 1];
    const abaAlvo = nomeAbaMensal(mesAlvo, anoAlvo);

    if (!useStoreAno.getState().anos.includes(anoAlvo)) {
      resultado.ausentes++;
      continue;
    }

    const snapshot = await snapshotDoAno(anoAlvo);
    const mesSnapshot = snapshot?.meses[siglaAlvo];
    if (!snapshot || !mesSnapshot) {
      resultado.ausentes++;
      continue;
    }

    const existente = mesSnapshot.registros.find((r) =>
      chaves.has(chaveDescricao(r.dados.DESCRIÇÃO)),
    );
    const observacao = avancarParcela(dados.OBSERVAÇÃO, i);

    try {
      if (existente) {
        if (detectarParcela(existente.dados.OBSERVAÇÃO)) {
          // Parcelado já cadastrado: não altera nem duplica.
          resultado.ignorados++;
          continue;
        }
        await servicoApi.escrita({
          acao: 'editar',
          aba: abaAlvo,
          linha: existente.linha,
          dados: {
            ...dados,
            ...grupoDoMes(i),
            OBSERVAÇÃO: observacao,
            DATA: existente.dados.DATA ?? '',
          },
        });
        resultado.atualizados++;
      } else {
        await servicoApi.escrita({
          acao: 'adicionar',
          aba: abaAlvo,
          dados: {
            ...dados,
            ...grupoDoMes(i),
            OBSERVAÇÃO: observacao,
            DATA: dados.DATA ? addMeses(dados.DATA, i) : '',
          },
        });
        resultado.criados++;
      }
    } catch {
      resultado.falhas++;
    }

    if (!resultado.anos.includes(anoAlvo)) resultado.anos.push(anoAlvo);
  }

  return resultado;
}

// ---------------------------------------------------------------------------
//  STORE
// ---------------------------------------------------------------------------
export const useStoreAno = create<EstadoAno>((set, get) => ({
  pronto: false,
  carregando: false,
  revalidacoes: 0,
  erro: null,
  escritasPendentes: 0,

  anos: [],
  anoSelecionado: null,
  snapshots: {},
  atualizadoEm: {},
  listas: null,

  inicializar: async () => {
    if (jaIniciou) return;
    jaIniciou = true;

    const token = useStoreAuth.getState().token;
    const cache = await servicoApi.cacheCarregar();

    if (cache && Object.keys(cache.snapshots).length > 0) {
      // CACHE EXISTE → mostra tudo imediatamente e revalida em segundo plano
      set({
        pronto: true,
        carregando: false,
        snapshots: cache.snapshots,
        anos: cache.anos,
        anoSelecionado:
          cache.anoSelecionado ?? anoPadrao(cache.anos),
        atualizadoEm: cache.atualizadoEm,
        listas: cache.listas,
      });
      if (!token) return; // sem login: mostra o cache e espera o usuário entrar
      void get().revalidar();
      void get().atualizarAnos();
      void carregarListas(true);
      return;
    }

    // Sem cache e sem login: não chama a API (evita erro na tela de login).
    if (!token) {
      set({ pronto: true, carregando: false });
      return;
    }

    // ÚNICO loading bloqueante do app: primeira abertura sem cache
    set({ pronto: true, carregando: true });
    await get().atualizarAnos();
    const anos = get().anos;
    const ano = anoPadrao(anos);

    if (ano != null) {
      set({ anoSelecionado: ano });
      await get().revalidar(ano);
    } else if (!get().erro) {
      set({ erro: 'Nenhum ano/aba encontrado na API.' });
    }
    set({ carregando: false });
    void carregarListas(true);
  },

  iniciarDados: async () => {
    // Chamado após o login: garante anos + ano selecionado carregados.
    if (get().anos.length === 0) {
      await get().atualizarAnos();
    }
    const anos = get().anos;
    const ano = get().anoSelecionado ?? anoPadrao(anos);

    if (ano != null) {
      if (get().anoSelecionado !== ano) {
        await get().selecionarAno(ano);
      } else {
        await get().revalidar(ano);
      }
    } else if (!get().erro) {
      set({ erro: 'Nenhum ano/aba encontrado na API.' });
    }
    void carregarListas(true);
  },

  selecionarAno: async (ano) => {
    if (ano === get().anoSelecionado) return;
    const existente = get().snapshots[ano];
    set({ anoSelecionado: ano });
    persistir();

    if (existente) {
      // cache do ano já existe → mostra na hora e revalida em silêncio
      const mes = useStoreUI.getState().mes;
      if (!existente.meses[mes]) {
        const primeiroComDados = (Object.keys(existente.meses) as SiglaMes[]).find(
          (s) => existente.meses[s],
        );
        if (primeiroComDados) useStoreUI.getState().setMes(primeiroComDados);
      }
      void get().revalidar(ano);
      return;
    }

    set({ carregando: true });
    await get().revalidar(ano);
    set({ carregando: false });
  },

  revalidar: async (anoPretendido) => {
    const alvo = anoPretendido ?? get().anoSelecionado;
    if (alvo == null) return;
    if (revalidacoesEmVoo.has(alvo)) return;
    revalidacoesEmVoo.add(alvo);

    set({ revalidacoes: get().revalidacoes + 1 });
    try {
      const snapshot = await servicoApi.getAno(alvo);
      set((estado) => ({
        snapshots: { ...estado.snapshots, [alvo]: snapshot },
        atualizadoEm: { ...estado.atualizadoEm, [alvo]: Date.now() },
        carregando: false,
        erro: null,
      }));
      persistir();
    } catch (e) {
      const mensagem = msgDeErro(e);
      if (get().erro !== mensagem) ui().toast('erro', mensagem);
      set({ erro: mensagem, carregando: false });
    } finally {
      revalidacoesEmVoo.delete(alvo);
      set({ revalidacoes: Math.max(0, get().revalidacoes - 1) });
    }
  },

  atualizarAnos: async () => {
    try {
      const resposta = await servicoApi.getAbas();
      const anos = Array.from(
        new Set(resposta.abas.filter((a) => a.ano !== null).map((a) => a.ano as number)),
      ).sort((a, b) => a - b);
      set({ anos, erro: null });
      persistir();
    } catch (e) {
      const mensagem = msgDeErro(e);
      if (get().erro !== mensagem) ui().toast('erro', mensagem);
      set({ erro: mensagem });
    }
  },

  // -------------------------------------------------------------------------
  //  LANÇAMENTOS MENSAIS
  // -------------------------------------------------------------------------
  adicionarLancamento: async (ano, aba, dados, lote) => {
    const sigla = siglaDeAba(aba);
    const mes = get().snapshots[ano]?.meses[sigla];
    if (!mes) {
      ui().toast('erro', `A aba "${aba}" não está disponível para o ano ${ano}.`);
      return null;
    }
    if (lote && lote.total > 1) {
      try {
        const resp = await servicoApi.escrita({
          acao: 'adicionar',
          aba,
          dados,
          lote,
        } as unknown as PayloadEscrita);
        if (!resp.sucesso) {
          const msg = 'erro' in resp ? String((resp as { erro?: unknown }).erro ?? '') : '';
          ui().toast('erro', msg || 'Falha ao criar lançamentos.');
          return null;
        }
        ui().toast('sucesso', `${lote.total} lançamentos criados (${lote.tipo}).`);
        await get().revalidar();
        return 'lote';
      } catch (e) {
        ui().toast('erro', msgDeErro(e));
        return null;
      }
    }

    const anterior = clonar(mes);
    const tempLinha = -(Math.floor(Math.random() * 1_000_000_000) + 1);
    const registroTemporario: Registro<LancamentoMensal> = {
      linha: tempLinha,
      dados: dados as LancamentoMensal,
    };
    const valor = Number(dados.VALOR) || 0;
    let linhaCriada: number | string | null = null;

    const ok = await executarEscrita({
      ano,
      payload: { acao: 'adicionar', aba, dados },
      otimizar: () =>
        patchMes(ano, sigla, (m) => ({
          ...m,
          registros: [...m.registros, registroTemporario],
          totalLancado: arredondar2(m.totalLancado + valor),
        })),
      reverter: () => restaurarMes(ano, sigla, anterior),
      aposSucesso: (resposta) => {
        if (!('linha' in resposta)) return;
        const linhaReal = resposta.linha;
        linhaCriada = linhaReal;
        const dadosConfirmados =
          'registro' in resposta && resposta.registro
            ? (resposta.registro as LancamentoMensal)
            : (dados as LancamentoMensal);
        patchMes(ano, sigla, (m) => ({
          ...m,
          registros: m.registros.map((r) =>
            r.linha === tempLinha ? { linha: linhaReal, dados: dadosConfirmados } : r,
          ),
        }));
      },
      mensagemSucesso: 'Lançamento adicionado.',
    });
    return ok ? linhaCriada : null;
  },

  editarLancamento: async (ano, aba, linha, dados, mesesRecorrencia = 0) => {
    const sigla = siglaDeAba(aba);
    const mes = get().snapshots[ano]?.meses[sigla];
    if (!mes) {
      ui().toast('erro', `A aba "${aba}" não está disponível para o ano ${ano}.`);
      return false;
    }
    const anterior = clonar(mes);
    const registroAnterior = mes.registros.find((r) => r.linha === linha);

    const meses = Math.min(Math.max(Math.floor(mesesRecorrencia) || 0, 0), 60);
    const parcelaBase = detectarParcela(dados.OBSERVAÇÃO);
    const grupoId =
      meses > 0
        ? (parcelaBase && registroAnterior?.dados.GRUPO_ID) ||
          globalThis.crypto?.randomUUID?.() ||
          `grp-${Date.now()}-${Math.random().toString(16).slice(2)}`
        : undefined;
    const dadosEscrita: DadosMensais = grupoId
      ? {
          ...dados,
          GRUPO_ID: grupoId,
          GRUPO_TIPO: parcelaBase ? 'parcela' : 'recorrente',
          GRUPO_INDICE: parcelaBase ? parcelaBase.atual : 1,
          GRUPO_TOTAL: parcelaBase ? parcelaBase.total : meses + 1,
        }
      : dados;

    const ok = await executarEscrita({
      ano,
      payload: { acao: 'editar', aba, linha, dados: dadosEscrita },
      otimizar: () =>
        patchMes(ano, sigla, (m) => {
          const registro = m.registros.find((r) => r.linha === linha);
          const antigo = Number(registro?.dados.VALOR ?? 0);
          const novo = dadosEscrita.VALOR !== undefined ? Number(dadosEscrita.VALOR) : NaN;
          const total =
            registro && Number.isFinite(novo) && novo !== antigo
              ? arredondar2(m.totalLancado - antigo + novo)
              : m.totalLancado;
          return {
            ...m,
            registros: m.registros.map((r) =>
              r.linha === linha ? { ...r, dados: { ...r.dados, ...dadosEscrita } } : r,
            ),
            totalLancado: total,
          };
        }),
      reverter: () => restaurarMes(ano, sigla, anterior),
      mensagemSucesso: 'Registro atualizado.',
    });

    // Recorrência aplicada em segundo plano (a edição em si já foi confirmada).
    if (ok && grupoId) {
      void (async () => {
        const resultado = await propagarRecorrencia(
          ano,
          aba,
          dadosEscrita,
          meses,
          grupoId,
          [dadosEscrita.DESCRIÇÃO, registroAnterior?.dados.DESCRIÇÃO],
        );
        for (const anoAfetado of resultado.anos) {
          await get().revalidar(anoAfetado);
        }

        const partes = [
          `${resultado.atualizados} atualizado(s)`,
          `${resultado.criados} criado(s)`,
        ];
        if (resultado.ignorados) partes.push(`${resultado.ignorados} parcelado(s) preservado(s)`);
        if (resultado.ausentes) partes.push(`${resultado.ausentes} mês(es) inexistente(s)`);

        const aplicados = resultado.atualizados + resultado.criados;
        if (resultado.falhas > 0) {
          ui().toast('erro', `Recorrência parcial: ${partes.join(', ')}.`);
        } else if (aplicados === 0) {
          ui().toast(
            'info',
            `Recorrência não aplicada: ${partes.join(', ')}. Crie o ano na Gestão Anual se precisar.`,
          );
        } else {
          const rotulo = resultado.mesesEfetivos;
          ui().toast('sucesso', `Recorrência em ${rotulo} mês(es): ${partes.join(', ')}.`);
        }
      })();
    }

    return ok;
  },

  removerLancamento: async (ano, aba, linha) => {
    const sigla = siglaDeAba(aba);
    const mes = get().snapshots[ano]?.meses[sigla];
    if (!mes) {
      ui().toast('erro', `A aba "${aba}" não está disponível para o ano ${ano}.`);
      return false;
    }
    const anterior = clonar(mes);
    const removido = mes.registros.find((r) => r.linha === linha);
    const valor = Number(removido?.dados.VALOR ?? 0);

    return executarEscrita({
      ano,
      payload: { acao: 'remover', aba, linha },
      otimizar: () =>
        patchMes(ano, sigla, (m) => ({
          ...m,
          registros: m.registros.filter((r) => r.linha !== linha),
          totalLancado: arredondar2(m.totalLancado - valor),
        })),
      reverter: () => restaurarMes(ano, sigla, anterior),
      mensagemSucesso: 'Registro removido.',
    });
  },

  // -------------------------------------------------------------------------
  //  DUPLICAR para o mês seguinte (contas fixas / parceladas)
  // -------------------------------------------------------------------------
  duplicarLancamento: async (ano, aba, linha) => {
    const sigla = siglaDeAba(aba);
    const mes = get().snapshots[ano]?.meses[sigla];
    const registro = mes?.registros.find((r) => r.linha === linha);
    if (!registro) {
      ui().toast('erro', 'Lançamento não encontrado.');
      return false;
    }
    const d = registro.dados;

    // Regra: não duplicar a última parcela ("12/12").
    const parcela = detectarParcela(d.OBSERVAÇÃO);
    if (parcela && parcela.atual >= parcela.total) {
      ui().toast('info', `A observação marca a última parcela (${parcela.atual}/${parcela.total}) — não duplicado.`);
      return false;
    }

    // Data-alvo = mês seguinte à DATA do próprio lançamento; fallback: a aba.
    const hojeMesAba = `${ano}-${String(SIGLAS.indexOf(sigla) + 1).padStart(2, '0')}`;
    const baseData = d.DATA && d.DATA.length >= 10 ? d.DATA : `${hojeMesAba}-01`;
    const [a0, m0] = baseData.slice(0, 7).split('-').map(Number);
    const mesAlvoNum = m0 === 12 ? 1 : m0 + 1;
    const anoAlvo = m0 === 12 ? a0 + 1 : a0;
    const siglaAlvo = SIGLAS[mesAlvoNum - 1];
    const abaAlvo = nomeAbaMensal(mesAlvoNum, anoAlvo);

    if (!get().snapshots[anoAlvo]?.meses[siglaAlvo]) {
      ui().toast(
        'info',
        `${NOMES_MESES[siglaAlvo]} de ${anoAlvo} não existe ainda — crie o ano ${anoAlvo} na Gestão Anual para duplicar.`,
      );
      return false;
    }

    const dados: DadosMensais = {
      CATEGORIA: d.CATEGORIA,
      VALOR: d.VALOR,
      DESCRIÇÃO: d.DESCRIÇÃO,
      'FORMA DE PGTO': d['FORMA DE PGTO'],
      TIPO: d.TIPO,
      'QUEM PAGA': d['QUEM PAGA'],
      OBSERVAÇÃO: observacaoAposDuplicar(d.OBSERVAÇÃO),
      DATA: addMeses(baseData, 1) ?? '',
    };

    const criado = await get().adicionarLancamento(anoAlvo, abaAlvo, dados);
    return !!criado;
  },

  // -------------------------------------------------------------------------
  //  SALÁRIO (nunca envia colunas calculadas)
  // -------------------------------------------------------------------------
  editarSalario: async (ano, linha, dados) => {
    const salario = get().snapshots[ano]?.salario;
    if (!salario) {
      ui().toast('erro', `A aba de salário do ano ${ano} não existe.`);
      return false;
    }
    const anterior = clonar(salario);

    return executarEscrita({
      ano,
      payload: { acao: 'editar', aba: salario.aba, linha, dados },
      otimizar: () =>
        patchSalario(ano, (s) => ({
          ...s,
          registros: s.registros.map((r) =>
            r.linha === linha ? { ...r, dados: { ...r.dados, ...dados } } : r,
          ),
        })),
      reverter: () => restaurarSalario(ano, anterior),
      mensagemSucesso: 'Salário atualizado.',
    });
  },

  // -------------------------------------------------------------------------
  //  EXTRAS (ganhos e gastos — sempre envia "tabela")
  // -------------------------------------------------------------------------
  adicionarExtra: async (ano, tabela, dados) => {
    const extras = get().snapshots[ano]?.extras;
    if (!extras) {
      ui().toast('erro', `A aba de extras do ano ${ano} não existe.`);
      return false;
    }
    const anterior = clonar(extras);
    const tempLinha = -(Math.floor(Math.random() * 1_000_000_000) + 1);
    const registroTemporario: Registro<LinhaExtra> = {
      linha: tempLinha,
      dados: dados as LinhaExtra,
    };

    const ok = await executarEscrita({
      ano,
      payload: { acao: 'adicionar', aba: extras.aba, tabela, dados },
      otimizar: () => patchExtras(ano, tabela, (lista) => [...lista, registroTemporario]),
      reverter: () => restaurarExtras(ano, anterior),
      aposSucesso: (resposta) => {
        if (!('linha' in resposta)) return;
        const linhaReal = resposta.linha;
        const dadosConfirmados =
          'registro' in resposta && resposta.registro
            ? (resposta.registro as LinhaExtra)
            : (dados as LinhaExtra);
        patchExtras(ano, tabela, (lista) =>
          lista.map((r) => (r.linha === tempLinha ? { linha: linhaReal, dados: dadosConfirmados } : r)),
        );
      },
      mensagemSucesso: 'Registro de extra adicionado.',
    });
    recalcularFreelanceNosSalarios(ano);
    return ok;
  },

  editarExtra: async (ano, tabela, linha, dados) => {
    const extras = get().snapshots[ano]?.extras;
    if (!extras) {
      ui().toast('erro', `A aba de extras do ano ${ano} não existe.`);
      return false;
    }
    const anterior = clonar(extras);

    const ok = await executarEscrita({
      ano,
      payload: { acao: 'editar', aba: extras.aba, linha, dados, tabela },
      otimizar: () =>
        patchExtras(ano, tabela, (lista) =>
          lista.map((r) => (r.linha === linha ? { ...r, dados: { ...r.dados, ...dados } } : r)),
        ),
      reverter: () => restaurarExtras(ano, anterior),
      mensagemSucesso: 'Registro de extra atualizado.',
    });
    recalcularFreelanceNosSalarios(ano);
    return ok;
  },

  removerExtra: async (ano, tabela, linha) => {
    const extras = get().snapshots[ano]?.extras;
    if (!extras) {
      ui().toast('erro', `A aba de extras do ano ${ano} não existe.`);
      return false;
    }
    const anterior = clonar(extras);

    const ok = await executarEscrita({
      ano,
      payload: { acao: 'remover', aba: extras.aba, linha, tabela },
      otimizar: () => patchExtras(ano, tabela, (lista) => lista.filter((r) => r.linha !== linha)),
      reverter: () => restaurarExtras(ano, anterior),
      mensagemSucesso: 'Registro de extra removido.',
    });
    recalcularFreelanceNosSalarios(ano);
    return ok;
  },

  // -------------------------------------------------------------------------
  //  ANOS
  // -------------------------------------------------------------------------
  criarNovoAno: async (ano) => {
    useStoreAno.setState({ escritasPendentes: get().escritasPendentes + 1 });
    try {
      const resposta = await servicoApi.escrita({ acao: 'criarAno', ano });
      const detalhe =
        'aviso' in resposta && resposta.aviso ? ` — ${resposta.aviso}` : '';
      ui().toast('sucesso', `Ano ${ano} criado${detalhe}.`);
      await get().atualizarAnos();
      persistir();
      return true;
    } catch (e) {
      ui().toast('erro', msgDeErro(e));
      return false;
    } finally {
      set({ escritasPendentes: Math.max(0, get().escritasPendentes - 1) });
    }
  },

  excluirAno: async (ano) => {
    const snapshotsAtuais = { ...get().snapshots };
    const atualizadoEmAtuais = { ...get().atualizadoEm };
    const anosAtuais = get().anos;

    useStoreAno.setState({ escritasPendentes: get().escritasPendentes + 1 });
    try {
      await servicoApi.escrita({ acao: 'removerAno', ano });

      // limpa cache local deste ano — os outros ficam intactos
      const snapshotsNovos = { ...snapshotsAtuais };
      delete snapshotsNovos[ano];

      const atualizadoEmNovos = { ...atualizadoEmAtuais };
      delete atualizadoEmNovos[ano];

      const anosNovos = anosAtuais.filter((a) => a !== ano);

      // troca de ano selecionado para o maior ano restante (nunca para o excluído)
      let selecionado = get().anoSelecionado;
      if (selecionado === ano) {
        const candidatos = anosNovos.filter((a) => a !== ano);
        selecionado = candidatos.length > 0
          ? candidatos.reduce((maior, atual) => (atual > maior ? atual : maior), candidatos[0])
          : null;
      }

      set({
        anos: anosNovos,
        snapshots: snapshotsNovos,
        atualizadoEm: atualizadoEmNovos,
        anoSelecionado: selecionado,
      });

      persistir();

      if (selecionado != null && selecionado !== ano) {
        void get().selecionarAno(selecionado);
      }

      ui().toast('sucesso', `Ano ${ano} excluído com sucesso.`);
      return true;
    } catch (e) {
      ui().toast('erro', msgDeErro(e));
      return false;
    } finally {
      set({ escritasPendentes: Math.max(0, get().escritasPendentes - 1) });
    }
  },

  gerarDashboard: async (ano) => {
    useStoreAno.setState({ escritasPendentes: get().escritasPendentes + 1 });
    try {
      const resposta = await servicoApi.escrita({ acao: 'atualizarDashboard', ano });
      const total = 'totalGeral' in resposta ? resposta.totalGeral : undefined;
      ui().toast(
        'sucesso',
        `Dashboard de ${ano} gerado na planilha${
          typeof total === 'number' ? ` (total ${total})` : ''
        }.`,
      );
      // o resumo local pode ter mudado → revalida em segundo plano
      void get().revalidar(ano);
      return true;
    } catch (e) {
      ui().toast('erro', msgDeErro(e));
      return false;
    } finally {
      set({ escritasPendentes: Math.max(0, get().escritasPendentes - 1) });
    }
  },
}));
