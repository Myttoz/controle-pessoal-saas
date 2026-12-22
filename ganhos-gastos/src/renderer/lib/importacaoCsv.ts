/**
 * Importação CSV — funções puras (sem efeito colateral).
 * Responsabilidade: normalizar texto, parsear data/valor pt-BR e sugerir
 * correspondências entre linhas do extrato e lançamentos existentes.
 *
 * Nenhuma função aqui grava dados. Bloco 2 = apenas sugestões.
 */
import type { LancamentoMensal, Registro, SiglaMes, SnapshotAno } from '@/types/api-types';

export interface LinhaCsv {
  indice: number;
  data: string;      // yyyy-MM-dd (vazio se inválida)
  dataRaw: string;
  descricao: string; // estabelecimento
  valor: number | null;
  valorRaw: string;
  hora: string;
  observacao: string; // coluna "observação" do CSV, se houver
  portador: string;
  parcela: string;
}

export interface LancamentoIndexado {
  ano: number;
  mes: SiglaMes;
  aba: string;
  linha: number | string;
  dados: LancamentoMensal;
  chave: string;
}

export interface SugestaoMatch {
  lancamento: LancamentoIndexado | null;
  pontos: number;
  confianca: 'alta' | 'media' | 'baixa' | 'nova';
  motivos: string[];
  descricaoSugerida: string;
  categoriaSugerida: string;
  observacaoSugerida: string;
}

export type AcaoImportacao = 'vincular' | 'novo' | 'ignorar';

export interface ResultadoImportacao {
  linha: LinhaCsv;
  sugestao: SugestaoMatch;
  acao: AcaoImportacao;
}

/** Remove acentos, pontuação e caixa — base para comparação tolerante. */
export function normalizar(s: string): string {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(s: string): Set<string> {
  return new Set(normalizar(s).split(' ').filter((t) => t.length >= 3));
}

/** 1 = idêntico; 0,8 = um contém o outro; senão razão de tokens em comum. */
export function similaridade(a: string, b: string): number {
  const na = normalizar(a);
  const nb = normalizar(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) return 0.8;
  // extratos colam palavras: "POSTOSAORAFAEL" vs "Posto Rafael"
  const ca = na.replace(/ /g, ''); const cb = nb.replace(/ /g, '');
  if (ca.includes(cb) || cb.includes(ca)) return 0.7;
  const ta = tokens(a); const tb = tokens(b);
  let comuns = 0;
  for (const t of ta) if (tb.has(t)) comuns++;
  const uniao = new Set([...ta, ...tb]).size;
  return uniao > 0 ? comuns / uniao : 0;
}

/** dd/mm/aaaa (ou aaaa-mm-dd) → yyyy-MM-dd. */
export function parseDataBr(v: string): string {
  const s = v.trim();
  if (!s) return '';
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return '';
}

/** Aceita "R$ 1,89", "R$ -2.406,10", "1.234,56", "1234.56". */
export function parseValorBr(v: string): number | null {
  const s = v.trim().replace(/\s/g, '').replace(/^R\$\s?/, '');
  if (!s) return null;
  const temVirgula = s.includes(',');
  const temPonto = s.includes('.');
  let norm = s;
  if (temVirgula && temPonto) norm = s.replace(/\./g, '').replace(',', '.');
  else if (temVirgula) norm = s.replace(',', '.');
  const n = Number(norm);
  return Number.isFinite(n) ? n : null;
}

/** Achata todos os meses do snapshot em uma lista indexada. */
export function indexarLancamentos(snapshots: Record<number, SnapshotAno | undefined>): LancamentoIndexado[] {
  const out: LancamentoIndexado[] = [];
  for (const [anoStr, snap] of Object.entries(snapshots)) {
    if (!snap) continue;
    const ano = Number(anoStr);
    for (const [sigla, mes] of Object.entries(snap.meses)) {
      if (!mes) continue;
      for (const r of mes.registros as Registro<LancamentoMensal>[]) {
        out.push({
          ano,
          mes: sigla as SiglaMes,
          aba: mes.aba,
          linha: r.linha,
          dados: r.dados,
          chave: `${ano}:${mes.aba}:${r.linha}`,
        });
      }
    }
  }
  return out;
}

/** Diferença em dias entre duas datas "yyyy-MM-dd" (null se alguma inválida). */
function diffDias(a: string, b: string): number | null {
  const da = Date.parse(`${a}T12:00:00`);
  const db = Date.parse(`${b}T12:00:00`);
  if (Number.isNaN(da) || Number.isNaN(db)) return null;
  return Math.round(Math.abs(da - db) / 86_400_000);
}

/**
 * Sugere a melhor correspondência para uma linha do CSV.
 * Critério principal: VALOR (em módulo — pix enviado pode vir negativo no
 * extrato e o lançamento mensal é positivo). Só vincula com valor igual;
 * data e nomes só desempatam entre valores iguais e aparecem nos motivos.
 * Pontos: valor igual 100 (próximo ≤ R$ 1,00: 30) · data igual 20 / ±1 dia 10 /
 * até 3 dias 5 · descrição parecida até 15 · observação parecida até 10 ·
 * portador na observação 5. Vínculo exige ≥ 100 (valor igual).
 */
export function sugerirMatch(
  linha: LinhaCsv,
  lancamentos: LancamentoIndexado[],
  anoAlvo: number | null,
): SugestaoMatch {
  const vazio: SugestaoMatch = {
    lancamento: null, pontos: 0, confianca: 'nova', motivos: [],
    descricaoSugerida: linha.descricao, categoriaSugerida: '', observacaoSugerida: linha.observacao,
  };
  if (linha.valor == null || !linha.data) return vazio;

  let melhor: SugestaoMatch = vazio;
  let melhorPontos = -1;
  const valorCsvAbs = Math.abs(linha.valor);

  for (const l of lancamentos) {
    if (anoAlvo != null && l.ano !== anoAlvo) continue;
    const motivos: string[] = [];
    let pontos = 0;

    const valorL = Math.abs(Number(l.dados.VALOR) || 0);
    const diffValor = Math.abs(valorL - valorCsvAbs);
    if (diffValor < 0.01) { pontos += 100; motivos.push('valor igual'); }
    else if (diffValor <= 1) { pontos += 30; motivos.push('valor próximo'); }

    const dataL = l.dados.DATA || '';
    const dd = dataL ? diffDias(dataL, linha.data) : null;
    if (dd === 0) { pontos += 20; motivos.push('data igual'); }
    else if (dd === 1) { pontos += 10; motivos.push('data próxima'); }
    else if (dd != null && dd <= 3) { pontos += 5; motivos.push('data próxima'); }

    const simDesc = similaridade(linha.descricao, l.dados.DESCRIÇÃO || '');
    if (simDesc >= 0.5) {
      const bonus = Math.round(simDesc * 15);
      pontos += bonus;
      motivos.push(`descrição ${Math.round(simDesc * 100)}%`);
    }

    const obs = l.dados.OBSERVAÇÃO || '';
    const simObs = similaridade(linha.descricao, obs);
    if (simObs >= 0.5) {
      const bonus = Math.round(simObs * 10);
      pontos += bonus;
      motivos.push(`observação ${Math.round(simObs * 100)}%`);
    }

    // Nomes genéricos (ex.: "MERCADO PAGO") — procurar o estabelecimento real
    // dentro das observações já anotadas pelo usuário.
    if (linha.portador && obs && normalizar(linha.portador).split(' ').some((t) => t.length >= 4 && normalizar(obs).includes(t))) {
      pontos += 5; motivos.push('portador na observação');
    }

    if (pontos > melhorPontos) {
      melhorPontos = pontos;
      const confianca: SugestaoMatch['confianca'] = pontos >= 120 ? 'alta' : pontos >= 100 ? 'media' : pontos >= 60 ? 'baixa' : 'nova';
      melhor = {
        // Só vincula com valor igual (>= 100); abaixo disso é só informação (motivos).
        lancamento: pontos >= 100 ? l : null,
        pontos, confianca, motivos,
        // prioriza a OBSERVAÇÃO do lançamento mensal (é onde o gasto é detalhado)
        descricaoSugerida: obs || l.dados.DESCRIÇÃO || linha.descricao,
        categoriaSugerida: l.dados.CATEGORIA || '',
        observacaoSugerida: obs || linha.observacao,
      };
    }
  }

  return melhor.pontos >= 60 ? melhor : vazio;
}

/** Ação inicial sugerida a partir da confiança. */
export function acaoSugerida(s: SugestaoMatch): AcaoImportacao {
  if (s.confianca === 'alta' || s.confianca === 'media') return 'vincular';
  return 'novo';
}

/**
 * Sinal das SAÍDAS no extrato, detectado pelos valores que casam (em módulo)
 * com os lançamentos do app: no modo PIX as saídas costumam ser negativas
 * (pix enviado) e as entradas positivas (pix recebido/rendimento); no modo
 * cartão, compras são positivas e pagamento de fatura é negativo.
 * Sem votos suficientes, usa o padrão do modo (pix: -1, cartão: +1).
 */
export function sinalSaidaDoExtrato(
  linhas: LinhaCsv[],
  lancamentos: LancamentoIndexado[],
  anoAlvo: number | null,
  modo: 'pix' | 'cartao',
): 1 | -1 {
  const valoresApp = new Set(
    lancamentos
      .filter((l) => anoAlvo == null || l.ano === anoAlvo)
      .map((l) => Math.abs(Number(l.dados.VALOR) || 0).toFixed(2)),
  );
  let pos = 0;
  let neg = 0;
  for (const l of linhas) {
    if (l.valor == null || l.valor === 0) continue;
    if (!valoresApp.has(Math.abs(l.valor).toFixed(2))) continue;
    if (l.valor > 0) pos++;
    else neg++;
  }
  if (pos !== neg) return neg > pos ? -1 : 1;
  return modo === 'pix' ? -1 : 1;
}
