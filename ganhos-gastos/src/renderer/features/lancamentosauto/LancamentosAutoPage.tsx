import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pencil, Plus, Search, Trash2, Zap } from 'lucide-react';
import { Botao } from '@/components/Botoes';
import { Campo, Entrada } from '@/components/Campos';
import { AreaErro, Carregando, EstadoVazio } from '@/components/Estados';
import { Modal } from '@/components/Modal';
import { formatarData, formatarMoeda } from '@/lib/formatar';
import { NOMES_MESES, SIGLAS } from '@/lib/meses';
import type { SiglaMes } from '@/types/api-types';
import { useStoreAno } from '@/store/storeAno';
import { useStoreUI } from '@/store/storeUI';
import {
  criarLancamentoAuto,
  editarLancamentoAuto,
  listarLancamentosAuto,
  removerLancamentoAuto,
  type LancamentoAutoDados,
  type LancamentoAutoRow,
} from '@/lib/lancamentosAuto';
import { FormLancamentoAuto } from './FormLancamentoAuto';

/**
 * Lançamentos Automáticos — cópia enxuta e INDEPENDENTE da aba Lançamentos
 * Mensais, só para testar lançamentos vindos de notificação do banco.
 * Não entra em nenhuma conta das outras abas.
 */
export function LancamentosAutoPage() {
  const anoSelecionado = useStoreAno((s) => s.anoSelecionado);
  const ano = anoSelecionado ?? new Date().getFullYear();
  const toast = useStoreUI((s) => s.toast);

  const [mes, setMes] = useState<SiglaMes>(() => SIGLAS[new Date().getMonth()]);
  const [todos, setTodos] = useState<LancamentoAutoRow[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [busca, setBusca] = useState('');
  const [form, setForm] = useState<{ modo: 'novo' } | { modo: 'editar'; registro: LancamentoAutoRow } | null>(null);
  const [paraExcluir, setParaExcluir] = useState<LancamentoAutoRow | null>(null);

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro(null);
    try {
      setTodos(await listarLancamentosAuto(ano));
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro ao carregar lançamentos automáticos.');
    } finally {
      setCarregando(false);
    }
  }, [ano]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const mesNum = SIGLAS.indexOf(mes) + 1;
  const contagemPorMes = useMemo(() => {
    const m = new Map<number, number>();
    for (const l of todos) m.set(l.mes, (m.get(l.mes) ?? 0) + 1);
    return m;
  }, [todos]);

  const visiveis = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    return todos.filter((l) => {
      if (l.mes !== mesNum) return false;
      if (!termo) return true;
      const alvo = `${l.descricao ?? ''} ${l.observacao ?? ''} ${l.categoria ?? ''}`.toLowerCase();
      return alvo.includes(termo);
    });
  }, [todos, mesNum, busca]);

  const totalMes = useMemo(
    () => Math.round(visiveis.reduce((s, l) => s + (Number(l.valor) || 0), 0) * 100) / 100,
    [visiveis],
  );

  const aoSalvar = async (dados: LancamentoAutoDados) => {
    if (form?.modo === 'editar') {
      await editarLancamentoAuto(form.registro.id, dados);
      toast('sucesso', 'Lançamento automático atualizado.');
    } else {
      await criarLancamentoAuto(dados);
      toast('sucesso', 'Lançamento automático criado.');
    }
    await carregar();
  };

  const confirmarExclusao = async () => {
    if (!paraExcluir) return;
    try {
      await removerLancamentoAuto(paraExcluir.id);
      toast('sucesso', 'Lançamento automático excluído.');
      await carregar();
    } catch (e) {
      toast('erro', e instanceof Error ? e.message : 'Erro ao excluir.');
    } finally {
      setParaExcluir(null);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5" title="Cópia independente para testar lançamentos via notificação do banco — não entra nas contas das outras abas">
          {SIGLAS.map((sigla) => {
            const ativo = sigla === mes;
            const temDados = (contagemPorMes.get(SIGLAS.indexOf(sigla) + 1) ?? 0) > 0;
            return (
              <button
                key={sigla}
                type="button"
                onClick={() => setMes(sigla)}
                title={NOMES_MESES[sigla]}
                className={`relative rounded-lg px-2.5 py-1.5 text-xs font-semibold tracking-wide transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                  ativo
                    ? 'bg-sky-600 text-white shadow-sm shadow-sky-900/40'
                    : 'bg-slate-800/70 text-slate-300 hover:bg-slate-700/80'
                }`}
              >
                {sigla}
                {temDados && !ativo && (
                  <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-emerald-400" />
                )}
              </button>
            );
          })}
        </div>
        <Botao variante="primario" icone={Plus} onClick={() => setForm({ modo: 'novo' })}>
          Novo lançamento
        </Botao>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
        <Campo rotulo="Buscar">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <Entrada
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Descrição, categoria, observação…"
              className="!pl-8"
            />
          </div>
        </Campo>
      </div>

      {carregando ? (
        <Carregando texto="Carregando lançamentos automáticos…" />
      ) : erro ? (
        <AreaErro mensagem={erro} aoTentar={() => void carregar()} />
      ) : visiveis.length === 0 ? (
        <EstadoVazio
          icone={Zap}
          titulo={`Sem lançamentos automáticos em ${NOMES_MESES[mes]}/${ano}`}
          descricao="Cadastre manualmente ou envie uma notificação pelo MacroDroid para testar."
          acao={
            <Botao variante="primario" icone={Plus} onClick={() => setForm({ modo: 'novo' })}>
              Novo lançamento
            </Botao>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/60">
          <div className="max-h-[55vh] overflow-auto">
            <table className="w-full min-w-[900px] table-fixed text-sm">
              <colgroup>
                <col className="w-[110px]" /><col className="w-[150px]" /><col className="w-[220px]" /><col className="w-[130px]" /><col className="w-[130px]" /><col className="w-[110px]" /><col className="w-[180px]" /><col className="w-[120px]" /><col className="w-[90px]" />
              </colgroup>
              <thead>
                <tr className="sticky top-0 z-10 border-b border-slate-800 bg-slate-950 text-left text-[11px] uppercase tracking-wider text-slate-500 [&>th]:bg-slate-950">
                  <th className="px-3 py-2.5 font-semibold">Data</th>
                  <th className="px-3 py-2.5 font-semibold">Categoria</th>
                  <th className="px-3 py-2.5 font-semibold">Descrição</th>
                  <th className="px-3 py-2.5 font-semibold">Forma</th>
                  <th className="px-3 py-2.5 font-semibold">Tipo</th>
                  <th className="px-3 py-2.5 font-semibold">Quem</th>
                  <th className="px-3 py-2.5 font-semibold">Observação</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Valor</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Ações</th>
                </tr>
              </thead>
              <tbody>
                {visiveis.map((l) => (
                  <tr key={l.id} className="border-b border-slate-800/70 transition hover:bg-slate-800/25">
                    <td className="px-3 py-2.5 tabular-nums text-slate-300">{l.data ? formatarData(l.data) : '—'}</td>
                    <td className="truncate px-3 py-2.5 text-slate-300" title={l.categoria ?? ''}>{l.categoria || '—'}</td>
                    <td className="truncate px-3 py-2.5 text-slate-200" title={l.texto_notificacao || l.descricao || ''}>
                      {l.descricao || '—'}
                      <span className={`ml-1.5 text-[10px] ${l.origem === 'notificacao' ? 'text-sky-400' : 'text-slate-500'}`}>
                        {l.origem === 'notificacao' ? 'via notificação' : 'manual'}
                      </span>
                    </td>
                    <td className="truncate px-3 py-2.5 text-slate-300" title={l.forma_pgt ?? ''}>{l.forma_pgt || '—'}</td>
                    <td className="truncate px-3 py-2.5 text-slate-300" title={l.tipo ?? ''}>{l.tipo || '—'}</td>
                    <td className="truncate px-3 py-2.5 text-slate-300" title={l.quem_paga ?? ''}>{l.quem_paga || '—'}</td>
                    <td className="truncate px-3 py-2.5 text-slate-400" title={l.observacao ?? ''}>{l.observacao || '—'}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-100">{formatarMoedaValor(l.valor)}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center justify-end gap-1">
                        <button type="button" title="Editar" aria-label="Editar lançamento automático" onClick={() => setForm({ modo: 'editar', registro: l })} className="rounded-md p-1.5 text-slate-400 transition hover:bg-slate-700/60 hover:text-sky-300">
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button type="button" title="Excluir" aria-label="Excluir lançamento automático" onClick={() => setParaExcluir(l)} className="rounded-md p-1.5 text-slate-400 transition hover:bg-rose-900/50 hover:text-rose-300">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-t border-slate-800 bg-slate-950/60 px-4 py-2.5 text-sm">
            <span className="text-slate-400">
              {visiveis.length} lançamento(s) · {NOMES_MESES[mes]}/{ano}
            </span>
            <span className="text-slate-400">
              Total do mês:{' '}
              <span className="font-semibold text-slate-100">{formatarMoeda(totalMes)}</span>
            </span>
          </div>
        </div>
      )}

      {form && (
        <FormLancamentoAuto
          ano={ano}
          mes={mesNum}
          registro={form.modo === 'editar' ? form.registro : null}
          aoFechar={() => setForm(null)}
          aoSalvar={aoSalvar}
        />
      )}

      <Modal
        aberto={paraExcluir !== null}
        titulo="Excluir lançamento automático"
        aoFechar={() => setParaExcluir(null)}
        largura="max-w-md"
        rodape={
          <>
            <Botao onClick={() => setParaExcluir(null)}>Cancelar</Botao>
            <Botao variante="perigo" icone={Trash2} onClick={() => void confirmarExclusao()}>
              Excluir
            </Botao>
          </>
        }
      >
        {paraExcluir && (
          <p className="text-sm text-slate-300">
            Remover “{paraExcluir.descricao || 'sem descrição'}” ({formatarMoeda(Number(paraExcluir.valor) || 0)})?
          </p>
        )}
      </Modal>
    </div>
  );
}

function formatarMoedaValor(v: number): string {
  return formatarMoeda(Number(v) || 0);
}
