// Lê da LOA o total, a divisão por entidade e o percentual de suplementação por anulação (art. 4º).
const VAL = '\\d{1,3}(?:\\.{1,2}\\d{3})*,\\d{2}';
const num = (s) => Number(s.replace(/\.+/g, '').replace(',', '.'));

export function lerLoa(texto) {
  const t = texto.replace(/\r/g, '');
  const out = {};
  let m = t.match(/LEI\s+N[ºo°]?\s*([\d.]{4,5})\s*,?\s*DE\s+(\d{1,2})\s+DE\s+([A-ZÇa-zç]+)\s+DE\s+(\d{4})/i);
  if (m) out.lei = +m[1].replace('.', '');
  m = t.match(/exerc[íi]cio\s+(?:financeiro\s+)?de\s+(\d{4})/i); if (m) out.ano = +m[1];
  const linhaValor = (rx) => { for (const l of t.split('\n')) { if (rx.test(l)) { const v = l.match(new RegExp(`(${VAL})\\s*$`)); if (v) return num(v[1]); } } return null; };
  out.prefeitura = linhaValor(/^\s*Prefeitura Municipal/i);
  out.saae = linhaValor(/^\s*Servi[çc]o (?:Aut[ôo]nomo )?de [ÁA]gua/i);
  out.camara = linhaValor(/^\s*C[âa]mara Municipal de/i);
  m = t.match(new RegExp(`TOTAL(?: GERAL)?\\s+R?\\$?\\s*(${VAL})`)); if (m) out.total = num(m[1]);
  const s = [out.prefeitura, out.saae, out.camara].filter((x) => x != null);
  if (s.length === 3 && Math.abs(s.reduce((a, b) => a + b, 0) - (out.total || 0)) > 1) {
    // "82.300,00,00" na LOA 2023: corrige a Prefeitura pelo total
    if (out.total) out.prefeitura = Math.round((out.total - out.saae - out.camara) * 100) / 100;
  }
  m = t.replace(/\s+/g, ' ').match(/III\s*-\s*(?:de|até)\s*(\d{1,2})\s*%/i); if (m) out.pct = +m[1];
  return out;
}
