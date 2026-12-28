import { useCallback, useEffect, useState } from 'react';
import { Copy, KeyRound, Pencil, Plus, Trash2 } from 'lucide-react';
import { Botao } from '@/components/Botoes';
import { Campo, Entrada, Selecao } from '@/components/Campos';
import { AreaErro, Carregando, EstadoVazio } from '@/components/Estados';
import { Modal } from '@/components/Modal';
import { useStoreUI } from '@/store/storeUI';
import { LISTAS } from '@/types/api-types';
import {
  criarCartao,
  editarCartao,
  gerarTokenPessoal,
  listarCartoes,
  removerCartao,
  type CartaoDados,
  type CartaoRow,
} from '@/lib/lancamentosAuto';

/**
 * Cartões/contas usados na detecção automática (MacroDroid): cada cadastro
 * diz, para um app de banco, qual forma de pagamento e tipo padrão usar.
 * Ex.: Nubank Pix -> Pix/PIX; Nubank Crédito -> NU/Fatura futura.
 */
export function CartoesPage() {
  const toast = useStoreUI((s) => s.toast);
  const [cartoes, setCartoes] = useState<CartaoRow[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [form, setForm] = useState<{ modo: 'novo' } | { modo: 'editar'; cartao: CartaoRow } | null>(null);
  const [paraExcluir, setParaExcluir] = useState<CartaoRow | null>(null);
  const [tokenNovo, setTokenNovo] = useState<string | null>(null);
  const [gerandoToken, setGerandoToken] = useState(false);

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro(null);
    try {
      setCartoes(await listarCartoes());
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro ao carregar cartões.');
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const salvar = async (dados: CartaoDados) => {
    if (form?.modo === 'editar') {
      await editarCartao(form.cartao.id, dados);
      toast('sucesso', 'Cartão atualizado.');
    } else {
      await criarCartao(dados);
      toast('sucesso', 'Cartão criado.');
    }
    await carregar();
  };

  const alternarAtivo = async (c: CartaoRow) => {
    try {
      await editarCartao(c.id, { ativo: !c.ativo });
      await carregar();
    } catch (e) {
      toast('erro', e instanceof Error ? e.message : 'Erro ao atualizar cartão.');
    }
  };

  const confirmarExclusao = async () => {
    if (!paraExcluir) return;
    try {
      await removerCartao(paraExcluir.id);
      toast('sucesso', 'Cartão excluído.');
      await carregar();
    } catch (e) {
      toast('erro', e instanceof Error ? e.message : 'Erro ao excluir.');
    } finally {
      setParaExcluir(null);
    }
  };

  const gerarToken = async () => {
    setGerandoToken(true);
    try {
      const token = await gerarTokenPessoal();
      setTokenNovo(token);
    } catch (e) {
      toast('erro', e instanceof Error ? e.message : 'Erro ao gerar token.');
    } finally {
      setGerandoToken(false);
    }
  };

  const copiarToken = async () => {
    if (!tokenNovo) return;
    try {
      await navigator.clipboard.writeText(tokenNovo);
      toast('sucesso', 'Token copiado — cole só no MacroDroid do celular.');
    } catch {
      toast('info', 'Selecione o token na caixa e copie manualmente.');
    }
  };

  return (
    <div className="space-y-3">
      <section
        className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5"
        title="Token pessoal do MacroDroid: cada token novo substitui o anterior no uso, mas os antigos continuam ativos até excluídos no banco. Guarde só no celular."
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">Token do MacroDroid</h3>
          <Botao icone={KeyRound} tamanho="sm" carregando={gerandoToken} onClick={() => void gerarToken()}>
            Gerar novo token
          </Botao>
        </div>
        {tokenNovo && (
          <div className="mt-3 rounded-lg border border-amber-700/50 bg-amber-500/10 p-3">
            <p className="break-all rounded bg-slate-950/70 px-2.5 py-2 font-mono text-xs text-amber-200">{tokenNovo}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Botao icone={Copy} tamanho="sm" onClick={() => void copiarToken()}>
                Copiar token
              </Botao>
              <span className="text-xs text-amber-200/80">
                Copie agora e cole só no MacroDroid do celular. Não compartilhe nem cole no chat.
              </span>
            </div>
          </div>
        )}
      </section>

      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-slate-500">{cartoes.length} cadastro(s)</span>
        <Botao variante="primario" icone={Plus} onClick={() => setForm({ modo: 'novo' })}>
          Novo cartão
        </Botao>
      </div>

      {carregando ? (
        <Carregando texto="Carregando cartões…" />
      ) : erro ? (
        <AreaErro mensagem={erro} aoTentar={() => void carregar()} />
      ) : cartoes.length === 0 ? (
        <EstadoVazio
          titulo="Nenhum cartão cadastrado"
          descricao="Cadastre cada app de banco (Nubank, XP, Mercado Pago) com sua forma e tipo padrão."
          acao={
            <Botao variante="primario" icone={Plus} onClick={() => setForm({ modo: 'novo' })}>
              Novo cartão
            </Botao>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/60">
          <div className="overflow-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/60 text-left text-[11px] uppercase tracking-wider text-slate-500">
                  <th className="px-3 py-2.5 font-semibold">Apelido</th>
                  <th className="px-3 py-2.5 font-semibold">Banco</th>
                  <th className="px-3 py-2.5 font-semibold">Forma</th>
                  <th className="px-3 py-2.5 font-semibold">Tipo padrão</th>
                  <th className="px-3 py-2.5 font-semibold">Categoria padrão</th>
                  <th className="px-3 py-2.5 font-semibold">Quem paga</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Ações</th>
                </tr>
              </thead>
              <tbody>
                {cartoes.map((c) => (
                  <tr key={c.id} className="border-b border-slate-800/70 transition hover:bg-slate-800/25">
                    <td className="px-3 py-2.5 font-medium text-slate-200" title={`ID p/ MacroDroid: ${c.id}`}>{c.apelido}</td>
                    <td className="px-3 py-2.5 text-slate-300">{c.banco || '—'}</td>
                    <td className="px-3 py-2.5 text-slate-300">{c.forma_pgto}</td>
                    <td className="px-3 py-2.5 text-slate-300">{c.tipo_padrao}</td>
                    <td className="px-3 py-2.5 text-slate-400">{c.categoria_padrao || '—'}</td>
                    <td className="px-3 py-2.5 text-slate-400">{c.quem_paga_padrao || '—'}</td>
                    <td className="px-3 py-2.5">
                      <button
                        type="button"
                        onClick={() => void alternarAtivo(c)}
                        title={c.ativo ? 'Ativo — clique para desativar' : 'Desativado — clique para ativar'}
                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${c.ativo ? 'bg-emerald-900/60 text-emerald-300' : 'bg-slate-800 text-slate-500'}`}
                      >
                        {c.ativo ? 'Ativo' : 'Desativado'}
                      </button>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center justify-end gap-1">
                        <button type="button" title="Editar" aria-label="Editar cartão" onClick={() => setForm({ modo: 'editar', cartao: c })} className="rounded-md p-1.5 text-slate-400 transition hover:bg-slate-700/60 hover:text-sky-300">
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button type="button" title="Excluir" aria-label="Excluir cartão" onClick={() => setParaExcluir(c)} className="rounded-md p-1.5 text-slate-400 transition hover:bg-rose-900/50 hover:text-rose-300">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {form && (
        <FormCartao
          cartao={form.modo === 'editar' ? form.cartao : null}
          aoFechar={() => setForm(null)}
          aoSalvar={salvar}
        />
      )}

      <Modal
        aberto={paraExcluir !== null}
        titulo="Excluir cartão"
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
        {paraExcluir && <p className="text-sm text-slate-300">Remover o cadastro “{paraExcluir.apelido}”?</p>}
      </Modal>
    </div>
  );
}

function FormCartao({
  cartao,
  aoFechar,
  aoSalvar,
}: {
  cartao: CartaoRow | null;
  aoFechar: () => void;
  aoSalvar: (dados: CartaoDados) => Promise<void>;
}) {
  const [apelido, setApelido] = useState(cartao?.apelido ?? '');
  const [banco, setBanco] = useState(cartao?.banco ?? '');
  const [forma, setForma] = useState(cartao?.forma_pgto ?? 'Pix');
  const [tipoPadrao, setTipoPadrao] = useState(cartao?.tipo_padrao ?? 'PIX');
  const [categoriaPadrao, setCategoriaPadrao] = useState(cartao?.categoria_padrao ?? '');
  const [quemPadrao, setQuemPadrao] = useState(cartao?.quem_paga_padrao ?? 'Eu');
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const salvar = async () => {
    if (!apelido.trim()) {
      setErro('Informe um apelido (ex.: Nubank Crédito).');
      return;
    }
    setSalvando(true);
    setErro(null);
    try {
      await aoSalvar({
        apelido: apelido.trim(),
        banco: banco.trim(),
        forma_pgto: forma,
        tipo_padrao: tipoPadrao,
        categoria_padrao: categoriaPadrao || null,
        quem_paga_padrao: quemPadrao || null,
        ativo: cartao?.ativo ?? true,
      });
      aoFechar();
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Erro ao salvar.');
    } finally {
      setSalvando(false);
    }
  };

  return (
    <Modal
      aberto
      titulo={cartao ? 'Editar cartão' : 'Novo cartão'}
      aoFechar={aoFechar}
      rodape={
        <>
          <Botao onClick={aoFechar} disabled={salvando}>Cancelar</Botao>
          <Botao variante="primario" carregando={salvando} onClick={() => void salvar()}>Salvar</Botao>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Campo rotulo="Apelido *">
          <Entrada value={apelido} onChange={(e) => setApelido(e.target.value)} placeholder="Ex.: Nubank Crédito" />
        </Campo>
        <Campo rotulo="Banco">
          <Entrada value={banco} onChange={(e) => setBanco(e.target.value)} placeholder="Ex.: Nubank, XP, Mercado Pago" />
        </Campo>
        <Campo rotulo="Forma de Pgto">
          <Selecao value={forma} onChange={(e) => setForma(e.target.value)}>
            {LISTAS['FORMA DE PGTO'].map((f) => (
              <option key={f} value={f}>{f}</option>
            ))}
          </Selecao>
        </Campo>
        <Campo rotulo="Tipo padrão">
          <Selecao value={tipoPadrao} onChange={(e) => setTipoPadrao(e.target.value)}>
            {LISTAS.TIPO.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </Selecao>
        </Campo>
        <Campo rotulo="Categoria padrão">
          <Selecao value={categoriaPadrao} onChange={(e) => setCategoriaPadrao(e.target.value)}>
            <option value="">(nenhuma)</option>
            {LISTAS.CATEGORIA.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </Selecao>
        </Campo>
        <Campo rotulo="Quem paga padrão">
          <Selecao value={quemPadrao} onChange={(e) => setQuemPadrao(e.target.value)}>
            <option value="">(Eu)</option>
            {LISTAS['QUEM PAGA'].map((q) => (
              <option key={q} value={q}>{q}</option>
            ))}
          </Selecao>
        </Campo>
      </div>
      {erro && <p className="mt-3 text-sm text-rose-400">{erro}</p>}
    </Modal>
  );
}
