// Robô de coleta diária – Contas Públicas de Paraisópolis-MG
// Roda no GitHub Actions (Node 20+, sem dependências).
// Baixa os dados abertos do Portal da Transparência (Fiorilli) e do SICONFI,
// gera docs/data/painel.json (lido pelo painel) e guarda o histórico diário.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agregar, resumir } from './agregar.mjs';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORTAL = 'https://portal.sgpcloud.net:9116/transparencia/VersaoJson/';
const SICONFI = 'https://apidatalake.tesouro.gov.br/ords/siconfi/tt/';
const ID_ENTE = 3147303; // IBGE Paraisópolis-MG
const ENTIDADES = ['1', '2']; // 1 = Prefeitura, 2 = SAAE

const agoraSP = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
const HOJE = `${agoraSP.getFullYear()}-${String(agoraSP.getMonth() + 1).padStart(2, '0')}-${String(agoraSP.getDate()).padStart(2, '0')}`;
const ANO = Number(process.env.ANO || agoraSP.getFullYear());

const status = {};
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

async function baixar(url, { tentativas = 4, timeout = 180000 } = {}) {
  let erro;
  for (let i = 0; i < tentativas; i++) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeout);
      const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'painel-contas-paraisopolis (dados abertos)' } });
      clearTimeout(t);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const txt = await r.text();
      return JSON.parse(txt);
    } catch (e) {
      erro = e;
      await espera(5000 * (i + 1));
    }
  }
  throw erro;
}

async function portal(nome, caminho) {
  const t0 = Date.now();
  try {
    const dados = await baixar(PORTAL + caminho);
    const lista = Array.isArray(dados) ? dados : [];
    status[nome] = { ok: true, linhas: lista.length, segundos: Math.round((Date.now() - t0) / 1000) };
    console.log(`  ok  ${nome}: ${lista.length} linhas`);
    return lista;
  } catch (e) {
    status[nome] = { ok: false, erro: String(e.message || e) };
    console.log(`  ERRO ${nome}: ${e.message || e}`);
    return null;
  }
}

async function siconfi(endpoint, params) {
  const itens = [];
  let offset = 0;
  for (let pag = 0; pag < 50; pag++) {
    const q = new URLSearchParams({ ...params, offset: String(offset) });
    const d = await baixar(`${SICONFI}${endpoint}?${q}`, { tentativas: 3, timeout: 90000 });
    const it = d.items || [];
    itens.push(...it);
    if (!d.hasMore || !it.length) break;
    offset += it.length;
  }
  return itens;
}

function periodo(ano) {
  return `DiaInicioPeriodo=01&MesInicialPeriodo=01&DiaFinalPeriodo=31&MesFinalPeriodo=12&Ano=${ano}`;
}

async function coletarPortal() {
  const out = {};
  for (const emp of ENTIDADES) {
    console.log(`Portal – entidade ${emp}`);
    const base = `ConectarExercicio=${ANO}`;
    const cons = 'MostraDadosConsolidado=False';
    out[emp] = {
      receita: await portal(`e${emp}.receita`, `Receitas/?${base}&Listagem=ReceitaOrcamentaria&${periodo(ANO)}&Empresa=${emp}&${cons}`),
      orgaos: await portal(`e${emp}.orgaos`, `Despesas/?${base}&Listagem=DespesasPorOrgao&${periodo(ANO)}&Empresa=${emp}&${cons}`),
      gerais: await portal(`e${emp}.empenhos`, `Despesas/?${base}&Listagem=DespesasGerais&${periodo(ANO)}&Empresa=${emp}&MostrarFornecedor=True&${cons}&UFParaFiltroCOVID=&MostrarCNPJFornecedor=True&ApenasIDEmpenho=False`),
      licitacoes: await portal(`e${emp}.licitacoes`, `LicitacoesEContratos/?${base}&Listagem=Licitacoes&Ano=${ANO}&Empresa=${emp}&${cons}`),
      contratos: await portal(`e${emp}.contratos`, `LicitacoesEContratos/?${base}&Listagem=Contratos&Ano=${ANO}&Empresa=${emp}&${cons}&ContratosApenasPublicados=False`),
      diarias: await portal(`e${emp}.diarias`, `Despesas/?${base}&Listagem=Diarias&${periodo(ANO)}&Empresa=${emp}&${cons}`),
      restos: await portal(`e${emp}.restos`, `Despesas/?${base}&Listagem=DespesasRestosPagar&${periodo(ANO)}&Empresa=${emp}&ApresentaNomeFavorecido=True&${cons}`),
    };
  }
  console.log('Portal – transferências e emendas');
  out.transf = await portal('transferencias', `Transferencias/?ConectarExercicio=${ANO}&Listagem=Transf&Empresa=1&MostraDadosConsolidado=False`);
  out.emendas = await portal('emendas166A', `Transferencias/?ConectarExercicio=${ANO}&Listagem=EmendasImpositivasArt166A&Empresa=1&MostraDadosConsolidado=False`);
  return out;
}

async function coletarSiconfi() {
  console.log('SICONFI');
  const anos = [ANO - 1, ANO];
  const s = { anos, extrato: [], rgfExecutivo: [], rgfLegislativo: [], rreo: null };
  try {
    for (const a of anos) s.extrato.push(...(await siconfi('extrato_entregas', { id_ente: ID_ENTE, an_referencia: a })));
    status['siconfi.extrato'] = { ok: true, linhas: s.extrato.length };
  } catch (e) { status['siconfi.extrato'] = { ok: false, erro: String(e.message || e) }; }

  // RGF: usa a periodicidade e o tipo que o município de fato entregou
  const rgfs = s.extrato.filter((e) => /Gest[ãa]o Fiscal/i.test(e.entregavel));
  let nRGF = 0;
  for (const e of rgfs) {
    const poder = /C[âa]mara/i.test(e.instituicao) ? 'L' : 'E';
    const tipo = /Simplificado/i.test(e.entregavel) ? 'RGF Simplificado' : 'RGF';
    try {
      const linhas = await siconfi('rgf', { an_exercicio: e.exercicio, in_periodicidade: e.periodicidade, nr_periodo: e.periodo, co_tipo_demonstrativo: tipo, co_esfera: 'M', co_poder: poder, id_ente: ID_ENTE });
      const reg = { ano: Number(e.exercicio), periodo: Number(e.periodo), periodicidade: e.periodicidade, linhas: linhas.filter((l) => /Anexo 0[126]/.test(l.anexo) && !/^<MR/.test(l.coluna)) };
      (poder === 'L' ? s.rgfLegislativo : s.rgfExecutivo).push(reg);
      nRGF++;
    } catch (e2) { console.log('  RGF falhou', e.exercicio, e.periodo, e2.message); }
  }
  status['siconfi.rgf'] = { ok: true, relatorios: nRGF };

  // RREO: o bimestre mais recente entregue
  const rreos = s.extrato.filter((e) => /Execu[çc][ãa]o Or[çc]ament[áa]ria/i.test(e.entregavel))
    .sort((a, b) => (b.exercicio - a.exercicio) || (b.periodo - a.periodo));
  if (rreos.length) {
    const e = rreos[0];
    const tipo = /Simplificado/i.test(e.entregavel) ? 'RREO Simplificado' : 'RREO';
    try {
      const linhas = await siconfi('rreo', { an_exercicio: e.exercicio, nr_periodo: e.periodo, co_tipo_demonstrativo: tipo, co_esfera: 'M', id_ente: ID_ENTE });
      s.rreo = { ano: Number(e.exercicio), periodo: Number(e.periodo), linhas: linhas.filter((l) => /Anexo 0[12]$/.test(l.anexo)) };
      status['siconfi.rreo'] = { ok: true, linhas: linhas.length };
    } catch (e2) { status['siconfi.rreo'] = { ok: false, erro: String(e2.message || e2) }; }
  }
  return s;
}

async function lerJSON(caminho, padrao) {
  try { return JSON.parse(await readFile(caminho, 'utf8')); } catch { return padrao; }
}

async function gravar(caminho, obj) {
  await mkdir(dirname(caminho), { recursive: true });
  await writeFile(caminho, JSON.stringify(obj));
}

async function principal() {
  console.log(`Coleta ${HOJE} – exercício ${ANO}`);
  const arqPainel = join(RAIZ, 'docs', 'data', 'painel.json');
  const arqHist = join(RAIZ, 'docs', 'data', 'historico.json');
  const arqEstado = join(RAIZ, 'dados', 'estado.json');

  const anteriorPainel = await lerJSON(arqPainel, null);
  const estado = await lerJSON(arqEstado, null);

  const raw = {
    geradoEm: new Date().toISOString(),
    hojeISO: HOJE,
    ano: ANO,
    portal: await coletarPortal(),
    siconfi: await coletarSiconfi(),
    status,
  };
  // Em virada de ano o estado anterior é de outro exercício: não compara
  const est = estado && estado.exercicio === ANO ? estado : null;
  const { painel, chaves } = agregar(raw, est);

  // Seções que falharam hoje: mantém a versão anterior, marcada como defasada
  let falhasPortal = 0;
  if (anteriorPainel && anteriorPainel.exercicio === ANO) {
    for (const [id, ent] of Object.entries(painel.entidades)) {
      const ant = anteriorPainel.entidades && anteriorPainel.entidades[id];
      for (const [k, v] of Object.entries(ent)) {
        if (v === null && ant && ant[k] && k !== 'novidades') { ent[k] = { ...ant[k], defasado: ant[k].defasado || anteriorPainel.geradoEm }; falhasPortal++; }
      }
    }
    for (const k of ['transferencias', 'emendas', 'lrf']) {
      if (painel[k] === null && anteriorPainel[k]) painel[k] = anteriorPainel[k];
    }
  }
  const tudoFalhou = Object.entries(status).filter(([k]) => /^e\d/.test(k)).every(([, v]) => !v.ok);

  // Mantém as chaves anteriores das entidades que falharam, para não perder a comparação
  const novasChaves = { ...(est ? est.chaves : {}), ...chaves };
  if (!tudoFalhou) {
    await gravar(arqEstado, { exercicio: ANO, geradoEm: painel.geradoEm, chaves: novasChaves });
  }

  // Histórico diário (um registro por dia)
  const hist = await lerJSON(arqHist, []);
  const reg = { data: HOJE, exercicio: ANO };
  for (const [id, ent] of Object.entries(painel.entidades)) {
    if (ent.defasado) continue;
    reg[id] = {
      arrecadado: ent.receita && !ent.receita.defasado ? ent.receita.total.arrecadado : null,
      empenhado: ent.despesa && !ent.despesa.defasado ? ent.despesa.total.empenhado : null,
      liquidado: ent.despesa && !ent.despesa.defasado ? ent.despesa.total.liquidado : null,
      pago: ent.despesa && !ent.despesa.defasado ? ent.despesa.total.pago : null,
      novosLancamentos: ent.novidades ? ent.novidades.quantidade : null,
    };
  }
  const h2 = hist.filter((h) => h.data !== HOJE);
  if (!tudoFalhou) h2.push(reg);
  h2.sort((a, b) => a.data.localeCompare(b.data));

  if (tudoFalhou && anteriorPainel) {
    anteriorPainel.ultimaTentativa = { em: raw.geradoEm, status };
    await gravar(arqPainel, anteriorPainel);
    console.error('\nO portal da transparência não respondeu. O painel manteve os dados anteriores.');
    process.exit(1);
  }
  await gravar(arqPainel, painel);
  await gravar(join(RAIZ, 'docs', 'data', 'resumo.json'), resumir(painel));
  await gravar(arqHist, h2);
  console.log(`\nPainel atualizado. Seções mantidas do dia anterior: ${falhasPortal}.`);
  if (tudoFalhou) process.exit(1);
}

principal().catch((e) => { console.error(e); process.exit(1); });
