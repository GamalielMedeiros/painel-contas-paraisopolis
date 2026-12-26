// Robô dos decretos de crédito adicional – Paraisópolis-MG
// 1) lista no site da Prefeitura os decretos de crédito suplementar/especial e as leis de crédito;
// 2) baixa os PDFs novos, extrai o texto (pdftotext; OCR com tesseract se for imagem) e lê os valores;
// 3) busca no Portal da Transparência a alteração de dotação de cada ano;
// 4) grava docs/data/suplementacoes/<ano>.json para a página "Suplementações e decretos".
// Precisa de poppler-utils (pdftotext, pdftoppm, pdfsig) e, para PDFs escaneados, tesseract-ocr-por.

import { readFile, writeFile, mkdir, mkdtemp, rm, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { lerDecreto, normalizarOcr } from './decretos-parse.mjs';
import { lerLoa } from './loa-parse.mjs';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://www.paraisopolis.mg.gov.br/servicos/instrumentos-normativos/';
const AJAX = 'https://www.paraisopolis.mg.gov.br/wp-admin/admin-ajax.php';
const PORTAL = 'https://portal.sgpcloud.net:9116/transparencia/VersaoJson/';
const ANO_INICIAL = 2023; // o Portal da Transparência atual começa em 2023
const VERSAO_LEITOR = 3; // aumente para reler todos os PDFs
const UA = { 'User-Agent': 'painel-contas-paraisopolis (dados abertos)' };
const CACHE = join(RAIZ, 'dados', 'decretos.json');
const SAIDA = join(RAIZ, 'docs', 'data', 'suplementacoes');

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const r2 = (v) => Math.round(v * 100) / 100;
const agoraSP = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
const ANO_ATUAL = agoraSP.getFullYear();
const status = {};

async function http(url, opt = {}, tentativas = 3) {
  let erro;
  for (let i = 0; i < tentativas; i++) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), opt.timeout || 120000);
      const r = await fetch(url, { ...opt, headers: { ...UA, ...(opt.headers || {}) }, signal: ctl.signal });
      clearTimeout(t);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r;
    } catch (e) { erro = e; await espera(4000 * (i + 1)); }
  }
  throw erro;
}

// ---------------------------------------------------------------- site da Prefeitura
async function listarSite() {
  const html = await (await http(SITE)).text();
  const nonce = (html.match(/"ajax_nonce":"(\w+)"/) || [])[1];
  const tabela = (html.match(/id="(ptp_[0-9a-f]+_\d+)"/) || [])[1];
  if (!nonce || !tabela) throw new Error('não achei a tabela de instrumentos normativos na página');
  const itens = new Map();
  for (const termo of ['suplementar', 'crédito especial', 'credito especial', 'crédito extraordinário', 'estima a receita']) {
    for (let inicio = 0; inicio < 3000; inicio += 100) {
      const p = new URLSearchParams({ table_id: tabela, action: 'ptp_load_posts', _ajax_nonce: nonce, draw: '1', start: String(inicio), length: '100', 'search[value]': termo, 'search[regex]': 'false', 'order[0][column]': '1', 'order[0][dir]': 'desc' });
      for (let i = 0; i < 5; i++) { p.append(`columns[${i}][data]`, i); p.append(`columns[${i}][searchable]`, 'true'); p.append(`columns[${i}][orderable]`, 'true'); p.append(`columns[${i}][search][value]`, ''); }
      const j = await (await http(AJAX, { method: 'POST', body: p, headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' } })).json();
      for (const d of j.data || []) {
        const titulo = d.title.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
        const [dd, mm, aa] = (d['cf:data'] || '').split('/');
        if (!aa || +aa < ANO_INICIAL - 1) continue;
        if (+aa < ANO_INICIAL && !/estima a receita/i.test(d['cf:descricao'] || '')) continue; // de 2022 só a LOA de 2023
        const pdfs = [...(d['cf:resultado'] || '').matchAll(/action="([^"]+)"/g)].map((m) => m[1]);
        const descricao = (d['cf:descricao'] || '').replace(/\s+/g, ' ').trim();
        const tipo = /^lei/i.test(titulo) ? 'lei' : /decreto/i.test(titulo) ? 'decreto' : (d['tax:tipo_instrumento'] || '').toLowerCase();
        const n = (titulo.match(/(\d\.?\d{3})(?:\s*\/\s*(\d{4}))?/) || [])[1];
        if (!n) continue;
        const numero = +n.replace('.', '');
        const id = `${tipo === 'lei' ? 'L' : 'D'}${numero}-${aa}`;
        const loa = /estima a receita/i.test(descricao);
        const credito = /cr[ée]dito/i.test(descricao);
        if (!loa && !credito) continue;
        itens.set(id, { id, tipo, numero, data: `${aa}-${mm}-${dd}`, titulo, descricao, pdf: pdfs[0] || null, loa });
      }
      if (!j.data || j.data.length < 100) break;
    }
  }
  return [...itens.values()];
}

// ---------------------------------------------------------------- PDF
async function baixarPdf(url, destino) {
  if (process.env.PDF_LOCAL) { // testes fora do GitHub: PDFs já baixados
    const nome = process.env.PDF_LOCAL_MAPA && JSON.parse(await readFile(process.env.PDF_LOCAL_MAPA, 'utf8'))[url];
    if (nome) { await writeFile(destino, await readFile(join(process.env.PDF_LOCAL, nome))); return; }
  }
  const alternativas = [url, url.replace('s3.us-east-1.amazonaws.com', 's3.amazonaws.com')];
  let erro;
  for (const u of [...new Set(alternativas)]) {
    try { const r = await http(u, { timeout: 180000 }, 2); await writeFile(destino, Buffer.from(await r.arrayBuffer())); return; } catch (e) { erro = e; }
  }
  throw erro;
}
function texto(pdf, dir) {
  let t = '';
  try { t = execFileSync('pdftotext', ['-layout', pdf, '-'], { maxBuffer: 64 << 20 }).toString(); } catch { t = ''; }
  if (t.replace(/\s/g, '').length > 300) return { t, ocr: false };
  try {
    execFileSync('pdftoppm', ['-r', '300', '-png', pdf, join(dir, 'pag')]);
    const pags = execFileSync('ls', [dir]).toString().split('\n').filter((f) => /^pag.*\.png$/.test(f)).sort();
    const partes = pags.map((p) => execFileSync('tesseract', [join(dir, p), '-', '-l', 'por', '--psm', '6'], { maxBuffer: 16 << 20 }).toString());
    return { t: normalizarOcr(partes.join('\n')), ocr: true };
  } catch (e) { return { t, ocr: false, erroOcr: String(e.message || e).slice(0, 120) }; }
}
function assinaturas(pdf) {
  try {
    const s = execFileSync('pdfsig', [pdf], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    const out = []; let atual = null;
    for (const l of s.split('\n')) {
      const n = l.match(/Signer Certificate Common Name:\s*(.+)$/); if (n) { atual = { nome: n[1].replace(/:\d{6,}$/, '').trim() }; out.push(atual); }
      const t = l.match(/Signing Time:\s*(\w{3}) (\d{2}) (\d{4}) (\d{2}:\d{2})/);
      if (t && atual) { const m = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 }[t[1]]; atual.data = `${t[3]}-${String(m).padStart(2, '0')}-${t[2]}`; }
    }
    return out;
  } catch { return []; }
}
const compactar = (linhas) => linhas.map((x) => [x.unidade, x.ficha, x.funcional, x.acao, x.elemento, x.elementoNome, x.fonte, x.valor]);

async function lerItem(item) {
  const reg = { ...item, versao: VERSAO_LEITOR, lidoEm: new Date().toISOString().slice(0, 10) };
  const pm = (item.pdf || '').match(/uploads\/(\d{4})\/(\d{2})\//); reg.postado = pm ? `${pm[1]}-${pm[2]}` : null;
  if (!item.pdf || item.tipo !== 'decreto') return reg;
  const dir = await mkdtemp(join(tmpdir(), 'dec-'));
  try {
    const arq = join(dir, 'a.pdf');
    await baixarPdf(item.pdf, arq);
    const { t, ocr, erroOcr } = texto(arq, dir);
    reg.ocr = ocr; if (erroOcr) reg.erroOcr = erroOcr;
    reg.assinaturas = assinaturas(arq);
    const d = lerDecreto(t);
    if (d.numero && d.numero !== item.numero) d.avisos.push(`o PDF publicado traz o decreto ${d.numero}`);
    if (!d.numero && !d.supl.length) d.avisos = ['o PDF publicado não é um decreto de crédito adicional'];
    const unidades = {};
    d.supl.concat(d.anul).forEach((x) => { if (x.unidade && x.nome) unidades[x.unidade] = x.nome; });
    reg.leitura = {
      numero: d.numero, data: d.data, lei: d.lei, total: d.total, especial: d.especial, formato: d.formato,
      recursos: d.recursos, fontesRecurso: d.fontesRecurso, unidades, supl: compactar(d.supl), anul: compactar(d.anul), avisos: d.avisos,
    };
  } catch (e) {
    reg.erro = String(e.message || e).slice(0, 200);
  } finally { await rm(dir, { recursive: true, force: true }); }
  return reg;
}

// ---------------------------------------------------------------- portal: alteração de dotação no ano
async function portalAno(ano, empresa) {
  const n = (s) => Number(String(s || '0').replace(/\./g, '').replace(',', '.'));
  const consulta = async (mes) => {
    const ultimo = new Date(ano, mes, 0).getDate();
    const url = `${PORTAL}Despesas/?ConectarExercicio=${ano}&Listagem=DespesasPorOrgao&DiaInicioPeriodo=01&MesInicialPeriodo=01&DiaFinalPeriodo=${ultimo}&MesFinalPeriodo=${mes}&Ano=${ano}&Empresa=${empresa}&MostraDadosConsolidado=False`;
    const lista = await (await http(url, { timeout: 180000 })).json();
    return (Array.isArray(lista) ? lista : []).map((o) => ({ codigo: o.CODIGO, nome: (o.DESCRICAO || '').trim(), inicial: n(o.DOTAC), alteracao: n(o.ALTDO), atualizada: n(o.DOTACAO_ATUALIZADA) }));
  };
  const orgaos = await consulta(12);
  const soma = (l, k) => r2(l.reduce((s, o) => s + o[k], 0));
  // alteração de dotação acumulada no fim de cada mês (só até o mês corrente)
  const ultimoMes = ano < ANO_ATUAL ? 12 : agoraSP.getMonth() + 1;
  const mensal = [];
  for (let m = 1; m <= 12; m++) mensal.push(m > ultimoMes ? null : m === 12 ? soma(orgaos, 'alteracao') : soma(await consulta(m), 'alteracao'));
  return { inicial: soma(orgaos, 'inicial'), alteracao: soma(orgaos, 'alteracao'), atualizada: soma(orgaos, 'atualizada'), orgaos, mensal, consultadoEm: new Date().toISOString().slice(0, 10) };
}

// ---------------------------------------------------------------- montagem por ano
const ENT = { '01': 'camara', '02': 'prefeitura', '03': 'saae' };
function resumoDecreto(r, loa) {
  const L = r.leitura;
  const base = { id: r.id, numero: r.numero, data: r.data, titulo: r.titulo, pdf: r.pdf, postado: r.postado, assinaturas: r.assinaturas || [], ocr: !!r.ocr };
  if (!L) return { ...base, entidade: null, avisos: [r.erro ? 'não foi possível ler o PDF' : 'sem PDF publicado'] };
  const porOrgao = {};
  for (const x of L.supl.concat(L.anul)) { const o = (x[0] || '').slice(0, 2); porOrgao[o] = (porOrgao[o] || 0) + x[7]; }
  const principal = Object.entries(porOrgao).sort((a, b) => b[1] - a[1])[0];
  const entidade = principal ? ENT[principal[0]] : null;
  const outros = Object.keys(porOrgao).filter((o) => principal && o !== principal[0]).map((o) => ({ entidade: ENT[o], supl: r2(L.supl.filter((x) => x[0].startsWith(o)).reduce((s, x) => s + x[7], 0)), anul: r2(L.anul.filter((x) => x[0].startsWith(o)).reduce((s, x) => s + x[7], 0)) }));
  // anulação da Reserva de Contingência (inciso VI do art. 4º: recurso próprio, fora do limite do inciso III)
  const reserva = r2(L.anul.filter((x) => /^99\.999/.test(x[2]) || /RESERVA DE CONTING/i.test(x[3] || '')).reduce((s, x) => s + x[7], 0));
  // § 5º: realocação dentro da mesma unidade, programa de trabalho/ação e categoria/grupo/modalidade não onera o limite
  const chave = (x) => `${x[0]}|${x[2]}|${(x[4] || '').slice(0, 6)}`;
  const s = {}, a = {};
  L.supl.forEach((x) => { s[chave(x)] = (s[chave(x)] || 0) + x[7]; });
  L.anul.forEach((x) => { a[chave(x)] = (a[chave(x)] || 0) + x[7]; });
  const mesmoGrupo = r2(Object.keys(a).reduce((t, k) => t + Math.min(a[k], s[k] || 0), 0));
  const leiLoa = !L.lei || L.lei === loa?.lei;
  return {
    ...base, entidade, outros, lei: L.lei || null, leiLoa, especial: !!L.especial, total: L.total, recursos: L.recursos,
    fontesRecurso: L.fontesRecurso, reserva, mesmoGrupo, unidades: L.unidades, supl: L.supl, anul: L.anul, avisos: L.avisos,
  };
}

async function main() {
  const cache = existsSync(CACHE) ? JSON.parse(await readFile(CACHE, 'utf8')) : { itens: {} };
  const loaCfg = JSON.parse(await readFile(join(RAIZ, 'dados', 'loa.json'), 'utf8'));

  // 1) lista do site
  let lista = null;
  try { lista = process.env.LISTA_LOCAL ? JSON.parse(await readFile(process.env.LISTA_LOCAL, 'utf8')) : await listarSite(); status.site = { ok: true, itens: lista.length }; console.log(`site: ${lista.length} atos`); }
  catch (e) { status.site = { ok: false, erro: String(e.message || e) }; console.log('ERRO site:', e.message || e); }

  // 2) PDFs novos ou trocados
  if (lista) {
    let novos = 0;
    for (const it of lista) {
      const c = cache.itens[it.id];
      if (c && c.pdf === it.pdf && c.versao === VERSAO_LEITOR && !c.erro) { Object.assign(c, { titulo: it.titulo, descricao: it.descricao, data: it.data, loa: it.loa }); continue; }
      cache.itens[it.id] = await lerItem(it); novos++;
      console.log(`  lido ${it.id}${cache.itens[it.id].erro ? ' (ERRO ' + cache.itens[it.id].erro + ')' : ''}`);
    }
    status.novos = novos;
    await writeFile(CACHE, JSON.stringify(cache));
  }

  // 3) anos e LOAs
  const itens = Object.values(cache.itens);
  const anos = [...new Set(itens.filter((i) => i.tipo === 'decreto').map((i) => +i.data.slice(0, 4)))].filter((a) => a >= ANO_INICIAL).sort();
  await mkdir(SAIDA, { recursive: true });
  const indice = { geradoEm: new Date().toISOString(), anos: [], status };
  for (const ano of anos) {
    let loa = loaCfg[ano] || null;
    if (!loa) {
      const l = itens.find((i) => i.loa && i.tipo === 'lei' && new RegExp(`${ano}`).test(i.descricao));
      if (l && l.pdf) {
        try {
          const dir = await mkdtemp(join(tmpdir(), 'loa-')); const arq = join(dir, 'l.pdf');
          await baixarPdf(l.pdf, arq);
          const t = execFileSync('pdftotext', ['-layout', '-l', '6', arq, '-']).toString();
          loa = { lei: l.numero, data: l.data, pdf: l.pdf, ...lerLoa(t), leis: [], automatico: true };
          await rm(dir, { recursive: true, force: true });
        } catch (e) { console.log(`LOA ${ano}:`, e.message); }
      }
    }
    let portal = null;
    const anterior = existsSync(join(SAIDA, `${ano}.json`)) ? JSON.parse(await readFile(join(SAIDA, `${ano}.json`), 'utf8')) : null;
    const fechado = ano < ANO_ATUAL && anterior?.portal?.prefeitura?.mensal && anterior.portal.consultadoEm > `${ano + 1}-01-31`;
    if (fechado) portal = anterior.portal;
    else try {
      portal = { prefeitura: await portalAno(ano, 1), saae: await portalAno(ano, 2), consultadoEm: new Date().toISOString().slice(0, 10) };
      status[`portal${ano}`] = { ok: true };
    } catch (e) {
      status[`portal${ano}`] = { ok: false, erro: String(e.message || e) };
      portal = anterior?.portal || null;
    }
    const decretos = itens.filter((i) => i.tipo === 'decreto' && +i.data.slice(0, 4) === ano).map((i) => resumoDecreto(i, loa)).sort((a, b) => a.data.localeCompare(b.data) || a.numero - b.numero);
    const leis = itens.filter((i) => i.tipo === 'lei' && !i.loa && +i.data.slice(0, 4) === ano).map((i) => ({ numero: i.numero, data: i.data, descricao: i.descricao, pdf: i.pdf }));
    const saida = { ano, geradoEm: indice.geradoEm, loa, portal, decretos, leis };
    await writeFile(join(SAIDA, `${ano}.json`), JSON.stringify(saida));
    const tot = (e) => r2(decretos.filter((d) => d.entidade === e).reduce((s, d) => s + (d.total || 0), 0));
    indice.anos.push({ ano, decretos: decretos.length, prefeitura: tot('prefeitura'), saae: tot('saae'), camara: tot('camara') });
    console.log(`${ano}: ${decretos.length} decretos`);
  }
  await writeFile(join(SAIDA, 'index.json'), JSON.stringify(indice));
}

main().catch((e) => { console.error(e); process.exit(0); }); // nunca derruba a coleta principal
