/**
 * Store dos DADOS LOCAIS (hora extra, férias, manutenção e configuração).
 *
 * Antes estes dados existiam apenas no dispositivo. Agora eles são:
 *   1. salvos localmente (disco no Electron / localStorage na web);
 *   2. sincronizados com a planilha pela ação `salvarDadosLocais` do proxy;
 *   3. mantidos em uma fila simples quando o dispositivo está sem internet.
 *
 * Regra de conflito: a última gravação vence (last-write-wins). Para uso
 * pessoal em poucos dispositivos isso é suficiente. O botão de exportar
 * backup gera um JSON que pode ser importado em qualquer versão.
 */
import { create } from 'zustand';
import type {
  ConfigLocal,
  DadosLocais,
  DespesasProximoMesConfig,
  LembreteFixo,
  RegistroFerias,
  RegistroHoraExtra,
  RegistroManutencao,
  ResumoMesConfig,
} from '@/types/dados-locais';
import { dadosLocaisVazios } from '@/types/dados-locais';
import { hojeISO } from '@/lib/formatar';
import { msgDeErro, servicoApi } from '@/services/api';
import { useStoreAuth } from './storeAuth';
import { useStoreUI } from './storeUI';

const PENDENTE_KEY = 'gg_sync_pendente';
const ULTIMA_SYNC_KEY = 'gg_ultima_sync';
const DEBOUNCE_SYNC_MS = 1200;

interface EstadoLocal {
  pronto: boolean;
  dados: DadosLocais;
  /** true quando já existe um arquivo/localStorage com dados neste dispositivo. */
  temLocal: boolean;
  sincronizando: boolean;
  /** true quando há alterações que ainda não chegaram ao servidor. */
  pendente: boolean;
  ultimaSincronizacao: number | null;
  erroSync: string | null;

  inicializar(): Promise<void>;
  /** Envia/recebe os dados locais. `manual` mostra toasts de resultado. */
  sincronizar(manual?: boolean): Promise<void>;

  setConfig(parcial: Partial<ConfigLocal>): void;
  /** Define o saldo inicial do ano (um valor por ano, usado
   *  como ponto de partida do Restante acumulado). */
  setSaldoInicial(ano: number, valor: number): void;
  /** Define/apaga o resumo de um mês (chave "AAAA-MM"). */
  setResumoMes(chave: string, valores: ResumoMesConfig | null): void;
  /** Define/apaga o total de horas extras (a 100%) do ponto eletrônico de um mês (chave "AAAA-MM"). */
  setPontoEletronico(chave: string, horas: number | null): void;

  adicionarHoraExtra(registro: Omit<RegistroHoraExtra, 'id'>): void;
  editarHoraExtra(id: string, parcial: Partial<RegistroHoraExtra>): void;
  removerHoraExtra(id: string): void;

  adicionarFerias(registro: Omit<RegistroFerias, 'id'>): void;
  editarFerias(id: string, parcial: Partial<RegistroFerias>): void;
  removerFerias(id: string): void;

  adicionarManutencao(registro: Omit<RegistroManutencao, 'id'>): void;
  editarManutencao(id: string, parcial: Partial<RegistroManutencao>): void;
  removerManutencao(id: string): void;

  adicionarLembreteFixo(registro: Omit<LembreteFixo, 'id'>): void;
  concluirLembreteFixo(id: string): void;
  removerLembreteFixo(id: string): void;
  /** Define/apaga fatura do cartão e despesas Pix do mês (chave "AAAA-MM"). */
  setDespesasProximoMes(chave: string, parcial: Partial<DespesasProximoMesConfig>): void;

  /** Gera e baixa um arquivo JSON com todos os dados locais. */
  exportarBackup(): void;
  /** Importa um arquivo gerado por `exportarBackup`. */
  importarBackup(texto: string): Promise<{ ok: boolean; mensagem: string }>;
}

let jaIniciou = false;
let timerSync: ReturnType<typeof setTimeout> | null = null;

function novoId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Garante que o objeto tenha todas as listas/config no formato esperado. */
function normalizar(carregado: DadosLocais | null | undefined): DadosLocais | null {
  if (!carregado || carregado.versao !== 1 || typeof carregado.config !== 'object') {
    return null;
  }
  const base = dadosLocaisVazios();
  const configDaVez = (carregado.config as ConfigLocal) ?? {};
  return {
    ...base,
    ...carregado,
    config: {
      ...base.config,
      ...configDaVez,
      saldoInicial:
        configDaVez.saldoInicial && typeof configDaVez.saldoInicial === 'object'
          ? configDaVez.saldoInicial
          : {},
      resumoMes:
        configDaVez.resumoMes && typeof configDaVez.resumoMes === 'object'
          ? configDaVez.resumoMes
          : {},
      pontoEletronico:
        configDaVez.pontoEletronico && typeof configDaVez.pontoEletronico === 'object'
          ? configDaVez.pontoEletronico
          : {},
      // 1ª vez que o app abre após esta versão: cria o lembrete fixo padrão
      // (o usuário pediu) — backup da pasta do projeto a cada 15 dias.
      // Depois disso, a lista nunca é preenchida de novo aqui.
      lembretesFixos:
        Array.isArray(configDaVez.lembretesFixos)
          ? configDaVez.lembretesFixos
          : [
              {
                id: novoId(),
                titulo: 'Backup da pasta do projeto (Drive)',
                intervaloDias: 15,
                ultimaConclusao: hojeISO(),
              },
            ],
      despesasProximoMes:
        configDaVez.despesasProximoMes && typeof configDaVez.despesasProximoMes === 'object'
          ? configDaVez.despesasProximoMes
          : {},
      alertasInteligentesAtivo: !!configDaVez.alertasInteligentesAtivo,
      orcamentosCategoria:
        configDaVez.orcamentosCategoria && typeof configDaVez.orcamentosCategoria === 'object'
          ? configDaVez.orcamentosCategoria
          : {},
      alertaOrcamentoPercentual:
        typeof configDaVez.alertaOrcamentoPercentual === 'number' && configDaVez.alertaOrcamentoPercentual > 0
          ? configDaVez.alertaOrcamentoPercentual
          : 80,
      conciliacao:
        configDaVez.conciliacao && typeof configDaVez.conciliacao === 'object'
          ? configDaVez.conciliacao
          : {},
      pagamentosBoleto:
        configDaVez.pagamentosBoleto && typeof configDaVez.pagamentosBoleto === 'object'
          ? configDaVez.pagamentosBoleto
          : {},
      importacoesCsv:
        configDaVez.importacoesCsv && typeof configDaVez.importacoesCsv === 'object'
          ? configDaVez.importacoesCsv
          : {},
      importacaoDefaults:
        configDaVez.importacaoDefaults && typeof configDaVez.importacaoDefaults === 'object'
          ? configDaVez.importacaoDefaults
          : {},
      opcoesPersonalizadas:
        configDaVez.opcoesPersonalizadas && typeof configDaVez.opcoesPersonalizadas === 'object'
          ? configDaVez.opcoesPersonalizadas
          : {},
    },
    horasExtras: Array.isArray(carregado.horasExtras) ? carregado.horasExtras : [],
    ferias: Array.isArray(carregado.ferias) ? carregado.ferias : [],
    manutencoes: Array.isArray(carregado.manutencoes) ? carregado.manutencoes : [],
  };
}

/** true quando não há nenhum registro nem configuração preenchida. */
function estaVazio(dados: DadosLocais): boolean {
  return (
    dados.horasExtras.length === 0 &&
    dados.ferias.length === 0 &&
    dados.manutencoes.length === 0 &&
    !dados.config.salarioBruto &&
    !dados.config.kmAtual &&
    Object.keys(dados.config.saldoInicial ?? {}).length === 0 &&
    Object.keys(dados.config.resumoMes ?? {}).length === 0 &&
    Object.keys(dados.config.pontoEletronico ?? {}).length === 0
  );
}

function lerPendente(): boolean {
  try {
    return localStorage.getItem(PENDENTE_KEY) === '1';
  } catch {
    return false;
  }
}

function marcarPendente(): void {
  try {
    localStorage.setItem(PENDENTE_KEY, '1');
  } catch {
    // armazenamento indisponível
  }
}

function limparPendente(): void {
  try {
    localStorage.removeItem(PENDENTE_KEY);
  } catch {
    // armazenamento indisponível
  }
}

function lerUltimaSync(): number | null {
  try {
    const valor = localStorage.getItem(ULTIMA_SYNC_KEY);
    return valor ? Number(valor) || null : null;
  } catch {
    return null;
  }
}

function gravarUltimaSync(ts: number): void {
  try {
    localStorage.setItem(ULTIMA_SYNC_KEY, String(ts));
  } catch {
    // armazenamento indisponível
  }
}

function toast(tipo: 'sucesso' | 'erro', texto: string): void {
  useStoreUI.getState().toast(tipo, texto);
}

/** Agenda um envio em segundo plano (debounce para não gravar a cada tecla). */
function agendarSync(): void {
  if (timerSync) clearTimeout(timerSync);
  timerSync = setTimeout(() => {
    timerSync = null;
    void useStoreLocal.getState().sincronizar();
  }, DEBOUNCE_SYNC_MS);
}

/** Aplica uma transformação, salva localmente e agenda a sincronização. */
function mutar(fn: (dados: DadosLocais) => DadosLocais): void {
  useStoreLocal.setState((estado) => {
    const dados: DadosLocais = {
      ...fn(estado.dados),
      versao: 1,
      salvoEm: Date.now(),
    };
    void servicoApi.localSalvar(dados);
    marcarPendente();
    agendarSync();
    return { dados, temLocal: true, pendente: true };
  });
}

export const useStoreLocal = create<EstadoLocal>((set, get) => {
  /** Adota os dados vindos do servidor e grava localmente. */
  async function adotarRemoto(remoto: DadosLocais, manual: boolean): Promise<void> {
    const dados = normalizar(remoto);
    if (!dados) return;
    set({
      dados,
      temLocal: true,
      pendente: false,
      ultimaSincronizacao: Date.now(),
      erroSync: null,
    });
    await servicoApi.localSalvar(dados);
    limparPendente();
    gravarUltimaSync(Date.now());
    if (manual) toast('sucesso', 'Dados atualizados a partir do servidor.');
  }

  return {
    pronto: false,
    dados: dadosLocaisVazios(),
    temLocal: false,
    sincronizando: false,
    pendente: false,
    ultimaSincronizacao: null,
    erroSync: null,

    inicializar: async () => {
      if (jaIniciou) return;
      jaIniciou = true;

      const carregado = await servicoApi.localCarregar();
      const normalizado = normalizar(carregado);
      const dados = normalizado ?? dadosLocaisVazios();

      set({
        dados,
        pronto: true,
        temLocal: !!normalizado,
        pendente: lerPendente(),
        ultimaSincronizacao: lerUltimaSync(),
      });

      // Em segundo plano: se houver login, busca o servidor.
      void get().sincronizar();
    },

    sincronizar: async (manual = false) => {
      if (get().sincronizando) return;

      const token = useStoreAuth.getState().token;
      if (!token) {
        if (manual) toast('erro', 'Faça login para sincronizar.');
        return;
      }

      set({ sincronizando: true, erroSync: null });
      try {
        const remoto = await servicoApi.dadosLocaisCarregar();
        const local = get().dados;
        const remotoDados = normalizar(remoto.dados);
        const remotoSalvoEm = Number(remoto.salvoEm) || Number(remotoDados?.salvoEm) || 0;
        const localSalvoEm = Number(local.salvoEm) || 0;
        const pendente = lerPendente() || get().pendente;
        const localVazio = estaVazio(local);

        if (remotoDados && !pendente && (!get().temLocal || localVazio)) {
          // Primeira abertura neste dispositivo (ou dados locais ainda vazios):
          // o servidor manda. Isso evita que um arquivo local vazio criado
          // antes desta atualização apague os dados que já estão na planilha.
          await adotarRemoto(remotoDados, manual);
        } else if (!remotoDados || pendente || localSalvoEm > remotoSalvoEm) {
          // Há alterações locais (ou o servidor está vazio): envia.
          const enviadoEm = localSalvoEm;
          await servicoApi.dadosLocaisSalvar(local);
          limparPendente();
          gravarUltimaSync(Date.now());
          set({ pendente: false, ultimaSincronizacao: Date.now() });

          // Se o usuário editou durante o envio, agenda outro.
          if (get().dados.salvoEm !== enviadoEm) agendarSync();
          if (manual) toast('sucesso', 'Dados enviados para o servidor.');
        } else if (remotoDados && remotoSalvoEm > localSalvoEm) {
          // O servidor está mais novo: adota.
          await adotarRemoto(remotoDados, manual);
        } else {
          limparPendente();
          gravarUltimaSync(Date.now());
          set({ pendente: false, ultimaSincronizacao: Date.now() });
          if (manual) toast('sucesso', 'Tudo já estava sincronizado.');
        }
      } catch (e) {
        const mensagem = msgDeErro(e);
        set({ erroSync: mensagem, pendente: lerPendente() });
        if (manual) toast('erro', `Não foi possível sincronizar: ${mensagem}`);
      } finally {
        set({ sincronizando: false });
      }
    },

    setConfig: (parcial) =>
      mutar((d) => ({
        ...d,
        config: {
          ...d.config,
          ...parcial,
          saldoInicial: { ...(d.config.saldoInicial ?? {}), ...(parcial.saldoInicial ?? {}) },
          resumoMes: { ...(d.config.resumoMes ?? {}), ...(parcial.resumoMes ?? {}) },
        },
      })),

    setSaldoInicial: (ano, valor) =>
      mutar((d) => ({
        ...d,
        config: {
          ...d.config,
          saldoInicial: {
            ...(d.config.saldoInicial ?? {}),
            [String(ano)]: Number.isFinite(valor) && valor >= 0 ? valor : 0,
          },
        },
      })),

    setPontoEletronico: (chave, horas) =>
      mutar((d) => {
        const mapa = { ...(d.config.pontoEletronico ?? {}) };
        const n = horas != null && Number.isFinite(horas) && horas > 0 ? horas : null;
        if (n == null) delete mapa[chave];
        else mapa[chave] = Math.round(n * 100) / 100;
        return { ...d, config: { ...d.config, pontoEletronico: mapa } };
      }),

    setResumoMes: (chave, valores) =>
      mutar((d) => {
        const mapa = { ...(d.config.resumoMes ?? {}) };
        if (valores) mapa[chave] = valores;
        else delete mapa[chave];
        return {
          ...d,
          config: { ...d.config, resumoMes: mapa },
        };
      }),

    // -----------------------------------------------------------------------
    //  HORA EXTRA
    // -----------------------------------------------------------------------
    adicionarHoraExtra: (registro) => {
      mutar((d) => ({
        ...d,
        horasExtras: [...d.horasExtras, { ...registro, id: novoId() }],
      }));
      toast('sucesso', 'Plantão registrado.');
    },
    editarHoraExtra: (id, parcial) =>
      mutar((d) => ({
        ...d,
        horasExtras: d.horasExtras.map((r) => (r.id === id ? { ...r, ...parcial } : r)),
      })),
    removerHoraExtra: (id) => {
      mutar((d) => ({ ...d, horasExtras: d.horasExtras.filter((r) => r.id !== id) }));
      toast('sucesso', 'Plantão removido.');
    },

    // -----------------------------------------------------------------------
    //  FÉRIAS
    // -----------------------------------------------------------------------
    adicionarFerias: (registro) => {
      mutar((d) => ({ ...d, ferias: [...d.ferias, { ...registro, id: novoId() }] }));
      toast('sucesso', 'Retirada de férias registrada.');
    },
    editarFerias: (id, parcial) =>
      mutar((d) => ({
        ...d,
        ferias: d.ferias.map((r) => (r.id === id ? { ...r, ...parcial } : r)),
      })),
    removerFerias: (id) => {
      mutar((d) => ({ ...d, ferias: d.ferias.filter((r) => r.id !== id) }));
      toast('sucesso', 'Registro de férias removido.');
    },

    // -----------------------------------------------------------------------
    //  MANUTENÇÃO
    // -----------------------------------------------------------------------
    adicionarManutencao: (registro) => {
      mutar((d) => ({
        ...d,
        manutencoes: [...d.manutencoes, { ...registro, id: novoId() }],
      }));
      toast('sucesso', 'Manutenção registrada.');
    },
    editarManutencao: (id, parcial) =>
      mutar((d) => ({
        ...d,
        manutencoes: d.manutencoes.map((r) => (r.id === id ? { ...r, ...parcial } : r)),
      })),
    removerManutencao: (id) => {
      mutar((d) => ({ ...d, manutencoes: d.manutencoes.filter((r) => r.id !== id) }));
      toast('sucesso', 'Manutenção removida.');
    },

    // ------------------------------------------------------------------
    //  LEMBRETES FIXOS (recorrências — ex.: backup a cada 15 dias)
    // ------------------------------------------------------------------
    adicionarLembreteFixo: (registro) => {
      mutar((d) => ({
        ...d,
        config: {
          ...d.config,
          lembretesFixos: [
            ...(d.config.lembretesFixos ?? []),
            { ...registro, id: novoId() },
          ],
        },
      }));
      toast('sucesso', 'Lembrete fixo adicionado.');
    },
    concluirLembreteFixo: (id) => {
      mutar((d) => ({
        ...d,
        config: {
          ...d.config,
          lembretesFixos: (d.config.lembretesFixos ?? []).map((l) =>
            l.id === id ? { ...l, ultimaConclusao: hojeISO() } : l,
          ),
        },
      }));
      toast('sucesso', 'Lembrete concluído — próximo aviso já agendado.');
    },
    removerLembreteFixo: (id) =>
      mutar((d) => ({
        ...d,
        config: {
          ...d.config,
          lembretesFixos: (d.config.lembretesFixos ?? []).filter((l) => l.id !== id),
        },
      })),
    setDespesasProximoMes: (chave, parcial) =>
      mutar((d) => {
        const mapa = { ...(d.config.despesasProximoMes ?? {}) };
        const atual = mapa[chave] ?? { faturaCartao: null, despesasPix: null, recebidoLivia: null };
        mapa[chave] = {
          ...atual,
          ...parcial,
        };
        return { ...d, config: { ...d.config, despesasProximoMes: mapa } };
      }),

    // -----------------------------------------------------------------------
    //  BACKUP (arquivo único para pendrive / nuvem)
    // -----------------------------------------------------------------------
    exportarBackup: () => {
      const pacote = {
        tipo: 'controle-pessoal-backup',
        versao: 1,
        exportadoEm: new Date().toISOString(),
        dadosLocais: get().dados,
      };
      const blob = new Blob([JSON.stringify(pacote, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `controle-pessoal-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('sucesso', 'Backup exportado.');
    },

    importarBackup: async (texto) => {
      try {
        const obj = JSON.parse(texto) as {
          dadosLocais?: DadosLocais;
        } & Partial<DadosLocais>;
        const bruto = (obj.dadosLocais ?? obj) as DadosLocais;
        const dados = normalizar(bruto);
        if (!dados) {
          return { ok: false, mensagem: 'Arquivo de backup inválido.' };
        }

        dados.salvoEm = Date.now();
        set({ dados, temLocal: true, pendente: true });
        await servicoApi.localSalvar(dados);
        marcarPendente();
        await get().sincronizar(true);
        return { ok: true, mensagem: 'Backup importado com sucesso.' };
      } catch (e) {
        return { ok: false, mensagem: msgDeErro(e) };
      }
    },
  };
});

/** Expõe o estado atual fora de componentes (para uso em handlers). */
export function estadoLocal(): DadosLocais {
  return useStoreLocal.getState().dados;
}
