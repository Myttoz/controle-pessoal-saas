import { useState } from 'react';
import { Botao } from '@/components/Botoes';
import { Campo, Entrada, EntradaMoeda, Selecao } from '@/components/Campos';
import { Modal } from '@/components/Modal';
import { hojeISO } from '@/lib/formatar';
import { LISTAS } from '@/types/api-types';
import type { LancamentoAutoDados, LancamentoAutoRow } from '@/lib/lancamentosAuto';

interface Props {
  ano: number;
  mes: number;
  registro?: LancamentoAutoRow | null;
  aoFechar: () => void;
  aoSalvar: (dados: LancamentoAutoDados) => Promise<void>;
}

type Erros = Partial<Record<'categoria' | 'valor' | 'descricao' | 'forma' | 'tipo' | 'quem' | 'data', string>>;

function opcoesComAtual(lista: readonly string[], atual: string): string[] {
  return atual && !lista.includes(atual) ? [atual, ...lista] : [...lista];
}

export function FormLancamentoAuto({ ano, mes, registro, aoFechar, aoSalvar }: Props) {
  const [categoria, setCategoria] = useState(registro?.categoria ?? '');
  const [valorDigitos, setValorDigitos] = useState(
    registro ? String(Math.round((Number(registro.valor) || 0) * 100)) : '',
  );
  const [descricao, setDescricao] = useState(registro?.descricao ?? '');
  const [forma, setForma] = useState(registro?.forma_pgt ?? '');
  const [tipo, setTipo] = useState(registro?.tipo ?? '');
  const [quem, setQuem] = useState(registro?.quem_paga ?? 'Eu');
  const [data, setData] = useState(registro?.data ?? hojeISO());
  const [observacao, setObservacao] = useState(registro?.observacao ?? '');
  const [erros, setErros] = useState<Erros>({});
  const [salvando, setSalvando] = useState(false);
  const enviandoRef = useState({ current: false })[0];

  const salvar = async () => {
    if (enviandoRef.current) return;
    const novos: Erros = {};
    const valor = valorDigitos === '' ? 0 : Number(valorDigitos) / 100;
    if (!categoria) novos.categoria = 'Selecione a categoria.';
    if (!(valor > 0)) novos.valor = 'Informe um valor maior que zero.';
    if (!descricao.trim()) novos.descricao = 'Informe a descrição.';
    if (!forma) novos.forma = 'Selecione a forma de pagamento.';
    if (!tipo) novos.tipo = 'Selecione o tipo.';
    if (!quem) novos.quem = 'Selecione quem paga.';
    if (!data) novos.data = 'Informe a data.';
    setErros(novos);
    if (Object.keys(novos).length > 0) return;

    const [a, m] = data.split('-').map(Number);
    enviandoRef.current = true;
    setSalvando(true);
    try {
      await aoSalvar({
        ano: Number.isFinite(a) && a > 0 ? a : ano,
        mes: Number.isFinite(m) && m >= 1 && m <= 12 ? m : mes,
        categoria,
        valor: Math.round(valor * 100) / 100,
        descricao: descricao.trim(),
        forma_pgt: forma,
        tipo,
        quem_paga: quem,
        data,
        observacao: observacao.trim() || null,
      });
      aoFechar();
    } finally {
      enviandoRef.current = false;
      setSalvando(false);
    }
  };

  return (
    <Modal
      aberto
      titulo={registro ? 'Editar lançamento automático' : 'Novo lançamento automático'}
      aoFechar={aoFechar}
      rodape={
        <>
          <Botao onClick={aoFechar} disabled={salvando}>
            Cancelar
          </Botao>
          <Botao variante="primario" carregando={salvando} onClick={() => void salvar()}>
            Salvar
          </Botao>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Campo rotulo="Categoria *">
          <Selecao value={categoria} onChange={(e) => setCategoria(e.target.value)}>
            <option value="">Selecione…</option>
            {opcoesComAtual(LISTAS.CATEGORIA, categoria).map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </Selecao>
          {erros.categoria && <span className="mt-1 block text-xs text-rose-400">{erros.categoria}</span>}
        </Campo>

        <Campo rotulo="Valor (R$) *">
          <EntradaMoeda value={valorDigitos} onChange={setValorDigitos} placeholder="0,00" />
          {erros.valor && <span className="mt-1 block text-xs text-rose-400">{erros.valor}</span>}
        </Campo>

        <Campo rotulo="Descrição *" className="sm:col-span-2">
          <Entrada value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder="Ex.: Cemig" />
          {erros.descricao && <span className="mt-1 block text-xs text-rose-400">{erros.descricao}</span>}
        </Campo>

        <Campo rotulo="Forma de Pgto *">
          <Selecao value={forma} onChange={(e) => setForma(e.target.value)}>
            <option value="">Selecione…</option>
            {opcoesComAtual(LISTAS['FORMA DE PGTO'], forma).map((f) => (
              <option key={f} value={f}>{f}</option>
            ))}
          </Selecao>
          {erros.forma && <span className="mt-1 block text-xs text-rose-400">{erros.forma}</span>}
        </Campo>

        <Campo rotulo="Tipo *">
          <Selecao value={tipo} onChange={(e) => setTipo(e.target.value)}>
            <option value="">Selecione…</option>
            {opcoesComAtual(LISTAS.TIPO, tipo).map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </Selecao>
          {erros.tipo && <span className="mt-1 block text-xs text-rose-400">{erros.tipo}</span>}
        </Campo>

        <Campo rotulo="Quem paga *">
          <Selecao value={quem} onChange={(e) => setQuem(e.target.value)}>
            <option value="">Selecione…</option>
            {opcoesComAtual(LISTAS['QUEM PAGA'], quem).map((q) => (
              <option key={q} value={q}>{q}</option>
            ))}
          </Selecao>
          {erros.quem && <span className="mt-1 block text-xs text-rose-400">{erros.quem}</span>}
        </Campo>

        <Campo rotulo="Data *">
          <Entrada type="date" value={data} onChange={(e) => setData(e.target.value)} />
          {erros.data && <span className="mt-1 block text-xs text-rose-400">{erros.data}</span>}
        </Campo>

        <Campo rotulo="Observação" className="sm:col-span-2">
          <Entrada value={observacao} onChange={(e) => setObservacao(e.target.value)} placeholder="Opcional" />
        </Campo>
      </div>
    </Modal>
  );
}
