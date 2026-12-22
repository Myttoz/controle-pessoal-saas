import { useEffect, useState } from 'react';
import { Campo, EntradaMoeda } from './Campos';
import { formatarMoeda } from '@/lib/formatar';
import { divisorHorasMes, hojeISO } from '@/lib/calculos';
import { useStoreLocal } from '@/store/storeLocal';

/**
 * Painel de configuração do SALÁRIO BRUTO — base de todos os cálculos de
 * hora extra e férias. Editável inline; salva automaticamente (nuvem via Supabase).
 * Mostra o valor de hora derivado (bruto ÷ divisor vigente) para conferência.
 * O divisor muda por data do lançamento: ÷220 até 15/12/2026, ÷210 de
 * 16/12/2026 (42 h/sem) e ÷200 de 16/12/2027 (40 h/sem).
 */
export function ConfigSalario() {
  const salarioBruto = useStoreLocal((s) => s.dados.config.salarioBruto);
  const cctSabadoSalvo = useStoreLocal((s) => s.dados.config.cctSabado ?? 135);
  const cctDomingoSalvo = useStoreLocal((s) => s.dados.config.cctDomingo ?? 190);
  const setConfig = useStoreLocal((s) => s.setConfig);

  const [texto, setTexto] = useState(
    salarioBruto > 0 ? String(Math.round(salarioBruto * 100)) : '',
  );
  const [textoCctSabado, setTextoCctSabado] = useState(String(Math.round(cctSabadoSalvo * 100)));
  const [textoCctDomingo, setTextoCctDomingo] = useState(String(Math.round(cctDomingoSalvo * 100)));
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    setTexto(salarioBruto > 0 ? String(Math.round(salarioBruto * 100)) : '');
  }, [salarioBruto]);

  useEffect(() => {
    setTextoCctSabado(String(Math.round(cctSabadoSalvo * 100)));
  }, [cctSabadoSalvo]);

  useEffect(() => {
    setTextoCctDomingo(String(Math.round(cctDomingoSalvo * 100)));
  }, [cctDomingoSalvo]);

  const aplicarCct = (campo: 'cctSabado' | 'cctDomingo', digitos: string) => {
    const centavos = digitos.trim() === '' ? 0 : Number(digitos);
    if (!Number.isFinite(centavos) || centavos < 0) return;
    setConfig({ [campo]: Math.round((centavos / 100) * 100) / 100 });
  };

  const aplicar = (digitos: string) => {
    if (digitos.trim() === '') {
      setConfig({ salarioBruto: 0 });
      setErro(null);
      return;
    }
    const centavos = Number(digitos);
    if (!Number.isFinite(centavos) || centavos < 0) {
      setErro('Informe um valor numérico.');
      return;
    }
    setErro(null);
    setConfig({ salarioBruto: Math.round((centavos / 100) * 100) / 100 });
  };

  const brutoBase =
    texto.trim() === '' ? 0 : Math.round((Number(texto) / 100) * 100) / 100;
  const divisorAtual = divisorHorasMes(hojeISO());
  const valorHora = brutoBase > 0 ? brutoBase / divisorAtual : 0;
  const valorHora50 = valorHora * 1.5;
  const valorHora100 = valorHora * 2;

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3">
      <div className="flex flex-wrap items-end gap-4">
        <div title={`Cálculo: salário bruto ÷ divisor da data do lançamento (até 15/12/2026 ÷ 220 · 16/12/2026 a 15/12/2027 ÷ 210 · de 16/12/2027 ÷ 200). Os valores ao lado usam o divisor vigente (${divisorAtual}). Fim de semana: presença até a jornada diária (8:48 até 15/12/2026 · 8:24 até 15/12/2027 · 8:00 depois) = valor fixo CCT; excedente = 100%. Sobre aviso (fim do plantão) = 50% integral · Ponto eletrônico = 100% · Férias = salário ÷ 30 + 1/3.`}>
        <Campo rotulo="Salário bruto mensal (R$)" className="w-52">
          <EntradaMoeda
            value={texto}
            onChange={(digitos) => setTexto(digitos)}
            onBlur={() => aplicar(texto)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            placeholder="Ex.: 2830"
          />
        </Campo>
        </div>

        <div title="Acordo CCT: valor fixo pago por sábado trabalhado (presença até a jornada diária; o excedente vai para os 100%)">
          <Campo rotulo="CCT sábado (R$)" className="w-36">
            <EntradaMoeda
              value={textoCctSabado}
              onChange={setTextoCctSabado}
              onBlur={() => aplicarCct('cctSabado', textoCctSabado)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
              placeholder="135,00"
            />
          </Campo>
        </div>

        <div title="Acordo CCT: valor fixo pago por domingo trabalhado (presença até a jornada diária; o excedente vai para os 100%)">
          <Campo rotulo="CCT domingo (R$)" className="w-36">
            <EntradaMoeda
              value={textoCctDomingo}
              onChange={setTextoCctDomingo}
              onBlur={() => aplicarCct('cctDomingo', textoCctDomingo)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
              placeholder="190,00"
            />
          </Campo>
        </div>

        <div className="flex flex-wrap gap-2">
          <IndicadorHora
            rotulo="Valor da hora"
            valor={valorHora}
            detalhe={`${divisorAtual} h/mês · vigente`}
            tom="slate"
          />
          <IndicadorHora
            rotulo="Hora 50%"
            valor={valorHora50}
            detalhe="plantão · × 1,5"
            tom="violet"
          />
          <IndicadorHora
            rotulo="Hora 100%"
            valor={valorHora100}
            detalhe="presencial · × 2"
            tom="sky"
          />
        </div>

        {erro && <p className="pb-1 text-sm text-rose-400">{erro}</p>}
      </div>

    </div>
  );
}

function IndicadorHora({
  rotulo,
  valor,
  detalhe,
  tom,
}: {
  rotulo: string;
  valor: number;
  detalhe: string;
  tom: 'slate' | 'violet' | 'sky';
}) {
  const cor =
    tom === 'violet' ? 'text-violet-300' : tom === 'sky' ? 'text-sky-300' : 'text-slate-100';

  return (
    <div className="min-w-[7.5rem] rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-1.5">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{rotulo}</p>
      <p className={`text-sm font-semibold tabular-nums ${cor}`}>{formatarMoeda(valor)}</p>
      <p className="text-[10px] text-slate-600">{detalhe}</p>
    </div>
  );
}
