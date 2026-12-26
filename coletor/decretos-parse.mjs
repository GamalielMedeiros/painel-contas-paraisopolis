// Lê o texto (pdftotext -layout) de um decreto de crédito adicional de Paraisópolis.
// Dois formatos: o do sistema Fiorilli (dez/2023 em diante) e o formato antigo (até nov/2023).

const MESES = { JANEIRO: 1, FEVEREIRO: 2, MARCO: 3, MARÇO: 3, ABRIL: 4, MAIO: 5, JUNHO: 6, JULHO: 7, AGOSTO: 8, SETEMBRO: 9, OUTUBRO: 10, NOVEMBRO: 11, DEZEMBRO: 12 };
const VAL = '-?\\d{1,3}(?:\\.\\d{3})*,\\d{2}';
export const num = (s) => (s == null ? null : Number(String(s).replace(/\./g, '').replace(',', '.')));
const r2 = (v) => Math.round(v * 100) / 100;
const iso = (d, m, y) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const semAcento = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function cabecalho(t) {
  const out = {};
  let m = t.match(/DECRETO\s+N[ºo°]?\s*0?(\d{4})\s*,?\s*DE\s+(\d{1,2})\s+DE\s+([A-ZÇ]+)\s+DE\s+(\d{4})(?:\s*-\s*LEI\s*N\.?\s*(\d{3,4}))?/i);
  if (m) {
    out.numero = +m[1];
    out.data = iso(+m[2], MESES[semAcento(m[3]).toUpperCase()] || MESES[m[3].toUpperCase()], m[4]);
    if (m[5]) out.lei = +m[5];
  }
  const tot = t.match(new RegExp(`(?:import[âa]ncia de|No valor de)\\s*R\\$\\s*(${VAL})`, 'i'));
  if (tot) out.total = num(tot[1]);
  if (!out.lei) { const l = t.match(/Lei Municipal N[ºo°]?\s*([\d.]{4,5})/i); if (l) out.lei = +l[1].replace('.', ''); }
  out.especial = /cr[ée]dito\s+(?:adicional\s+)?especial/i.test(t.slice(0, 1500));
  return out;
}

// ---------- formato Fiorilli (dez/2023 em diante)
function formatoNovo(t) {
  const linhas = t.split('\n');
  const supl = [], anul = [], recursos = { excesso: 0, superavit: 0, anulacao: 0 }, fontesRecurso = [];
  let unidade = null, atual = null, modo = 'linhas', tipoRec = null;
  const RX_UNID = /^\s*(0[123])\s+(\d{2})\s+(\d{2})\s+([A-Z]\S.*?)\s*$/;
  const RX_FICHA = new RegExp(`^\\s*(?:Ficha:\\s*)?(\\d{1,4})\\s+(\\d{2}\\.\\d{3}\\.\\d{4}\\.\\d{4}\\.\\d{4})\\s+(.*?)\\s*(${VAL})\\s*$`);
  const RX_ELEM = /^\s*(\d\.\d\.\d{2}\.\d{2}\.\d{2})\s+(.+?)(?:\s{2,}F\.R\..*)?\s*$/;
  const RX_FONTE = /^\s*(\d{3})\s+([A-Za-zÀ-ú]\S.*?)\s*$/;
  const RX_REC = new RegExp(`^\\s*(Excesso|Super[áa]vit Financeiro|Opera[çc][ãa]o de Cr[ée]dito|Reserva de Conting[êe]ncia)\\s*:\\s*(${VAL})\\s*$`, 'i');
  const RX_FREC = new RegExp(`^\\s*(\\d{3})\\s+(\\d{3})\\s+(.*?)\\s*(${VAL})\\s*$`);
  for (const l of linhas) {
    if (/^\s*Artigo 2/i.test(l)) { modo = 'recursos'; atual = null; continue; }
    if (/^\s*Artigo 3/i.test(l)) { modo = 'fim'; break; }
    if (modo === 'recursos') {
      const r = l.match(RX_REC);
      if (r) {
        tipoRec = /exces/i.test(r[1]) ? 'excesso' : /super/i.test(r[1]) ? 'superavit' : /opera/i.test(r[1]) ? 'operacao' : 'reserva';
        recursos[tipoRec] = (recursos[tipoRec] || 0) + num(r[2]);
        continue;
      }
      if (/^\s*Anula[çc][ãa]o\s*:?\s*$/i.test(l)) { modo = 'linhas'; tipoRec = null; continue; }
      const f = l.match(RX_FREC);
      if (f && tipoRec) { fontesRecurso.push({ tipo: tipoRec, fonte: f[1], nome: f[3].trim(), valor: num(f[4]) }); continue; }
    }
    if (modo !== 'linhas') continue;
    const u = l.match(RX_UNID);
    if (u && !RX_FICHA.test(l)) { unidade = { orgao: u[1], unidade: `${u[1]}.${u[2]}.${u[3]}`, nome: u[4].replace(/\s+/g, ' ') }; continue; }
    const fi = l.match(RX_FICHA);
    if (fi) {
      const v = num(fi[4]);
      atual = { ...(unidade || {}), ficha: +fi[1], funcional: fi[2], acao: fi[3].replace(/\s+/g, ' ').trim(), valor: Math.abs(v), elemento: null, elementoNome: null, fonte: null, fonteNome: null };
      (v < 0 ? anul : supl).push(atual);
      continue;
    }
    if (!atual) continue;
    const e = l.match(RX_ELEM);
    if (e && !atual.elemento) { atual.elemento = e[1]; atual.elementoNome = e[2].trim(); continue; }
    const fo = l.match(RX_FONTE);
    if (fo && atual.elemento && !atual.fonte) { atual.fonte = fo[1]; atual.fonteNome = fo[2].trim(); continue; }
    const sub = !atual.elemento && l.match(/^\s*([A-Z][A-Z0-9 .,\/-]{6,}?)\s+F\.?\s?R\.?/);
    if (sub) { atual.programa = atual.acao; atual.acao = sub[1].replace(/\s+/g, ' ').trim(); continue; }
  }
  recursos.anulacao = r2(anul.reduce((s, x) => s + x.valor, 0));
  return { supl, anul, recursos, fontesRecurso };
}

// ---------- formato antigo (até nov/2023)
function formatoAntigo(t) {
  const linhas = t.split('\n');
  const supl = [], anul = [], recursos = { excesso: 0, superavit: 0, anulacao: 0 };
  let classif = null, alvo = supl, totalAnul = null;
  const RX_CLASS = /^\s*(0[123])\.(\d{2})\.(?:(\d{2})\.)?(\d{2}\.\d{3}\.\d{4})\.(\d)\.(\d{3})-\s*(.+?)\s*$/;
  const RX_ITEM = new RegExp(`^\\s*(\\d{6})\\s*-\\s*(.+?)\\s{2,}(\\d{1,4})\\s*([A-Z0-9.]*)\\s+(\\d{3,7})\\s+(${VAL})\\s*$`);
  for (const l of linhas) {
    if (/ANULA[ÇC][ÃA]O DE DOTA/i.test(l)) { alvo = anul; continue; }
    let m = l.match(new RegExp(`^\\s*TOTAL DE ANULA[ÇC][ÃA]O\\s+(${VAL})`, 'i')); if (m) { totalAnul = num(m[1]); continue; }
    m = l.match(new RegExp(`^\\s*SUPER[ÁA]VIT FINANCEIRO\\s+(${VAL})`, 'i')); if (m) { recursos.superavit += num(m[1]); continue; }
    m = l.match(new RegExp(`^\\s*EXCESSO DE ARRECADA[ÇC][ÃA]O\\s+(${VAL})`, 'i')); if (m) { recursos.excesso += num(m[1]); continue; }
    m = l.match(new RegExp(`^\\s*RESERVA DE CONTING[ÊE]NCIA\\s+(${VAL})`, 'i')); if (m) { recursos.reserva = (recursos.reserva || 0) + num(m[1]); continue; }
    const c = l.match(RX_CLASS);
    if (c) { classif = { orgao: c[1], unidade: `${c[1]}.${c[2]}.${c[3] || '00'}`, funcional: `${c[4]}.${c[5]}${c[6]}.0000`, acao: c[7].replace(/\s+/g, ' ') }; continue; }
    const it = l.match(RX_ITEM);
    if (it && classif) {
      const el = it[1];
      const fonteFull = it[5];
      const fonte = fonteFull.length === 7 ? fonteFull.slice(1, 4) : fonteFull;
      alvo.push({ ...classif, nome: null, ficha: +it[3], elemento: `${el[0]}.${el[1]}.${el.slice(2, 4)}.${el.slice(4, 6)}.00`, elementoNome: it[2].trim(), fonte, fonteNome: it[4] || null, valor: num(it[6]) });
    }
  }
  recursos.anulacao = r2(anul.reduce((s, x) => s + x.valor, 0));
  if (totalAnul != null && Math.abs(totalAnul - recursos.anulacao) > 0.01) recursos.anulacaoInformada = totalAnul;
  return { supl, anul, recursos, fontesRecurso: [] };
}

// Corrige erros típicos do OCR (o, l e 0 trocados no número do artigo)
export function normalizarOcr(t) {
  return t.replace(/Artigo\s+[lI1]o\b/g, 'Artigo 1o').replace(/Artigo\s+20\b/g, 'Artigo 2o').replace(/Artigo\s+30\b/g, 'Artigo 3o')
    .replace(/\(\s*\+\s*\)/g, '( + )').replace(/\(\s*-\s*\)/g, '( - )');
}

export function lerDecreto(texto) {
  const t = texto.replace(/\r/g, '');
  const cab = cabecalho(t);
  const antigo = /CR[ÉE]DITO\(S\)|TOTAL DE RECURSOS|FICHA FONTE/.test(t) && !/Ficha:\s*\d/.test(t);
  const corpo = antigo ? formatoAntigo(t) : formatoNovo(t);
  const somaSupl = r2(corpo.supl.reduce((s, x) => s + x.valor, 0));
  const somaRec = r2(corpo.recursos.anulacao + corpo.recursos.excesso + corpo.recursos.superavit + (corpo.recursos.operacao || 0) + (corpo.recursos.reserva || 0));
  const orgaos = [...new Set(corpo.supl.concat(corpo.anul).map((x) => x.orgao).filter(Boolean))];
  const entidade = orgaos.length === 1 ? { '01': 'camara', '02': 'prefeitura', '03': 'saae' }[orgaos[0]] : orgaos.length ? 'mista' : null;
  const avisos = [];
  if (cab.total == null) avisos.push('valor total não encontrado no texto');
  else {
    if (Math.abs(somaSupl - cab.total) > 0.05) avisos.push(`soma das dotações suplementadas (${somaSupl.toFixed(2)}) difere do total do decreto`);
    if (Math.abs(somaRec - cab.total) > 0.05) avisos.push(`soma dos recursos (${somaRec.toFixed(2)}) difere do total do decreto`);
  }
  if (corpo.recursos.anulacaoInformada != null) avisos.push('total de anulação informado no decreto difere da soma das linhas');
  if (!corpo.supl.length) avisos.push('nenhuma dotação lida');
  return { ...cab, formato: antigo ? 'antigo' : 'fiorilli', entidade, orgaos, ...corpo, somaSupl, somaRec, avisos };
}
