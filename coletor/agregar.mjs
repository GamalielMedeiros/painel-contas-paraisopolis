// Transforma os dados brutos (portal Fiorilli + SICONFI) no arquivo painel.json.
// Função pura: não acessa a internet nem arquivos. Testável no navegador.

export function num(v) {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return v;
  let s = String(v).trim();
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const x = parseFloat(s);
  return Number.isFinite(x) ? x : 0;
}

export function dataISO(v) {
  // "18/12/2026 00:00:00" -> "2026-12-18"
  const m = String(v || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

const r2 = (x) => Math.round(x * 100) / 100;
const limpa = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const corta = (s, n) => { s = limpa(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

function agrupa(linhas, chave, campos) {
  const m = new Map();
  for (const l of linhas) {
    const k = chave(l);
    if (k === null || k === undefined || k === '') continue;
    let g = m.get(k);
    if (!g) { g = { nome: k, n: 0 }; for (const c of Object.keys(campos)) g[c] = 0; m.set(k, g); }
    g.n += 1;
    for (const [c, f] of Object.entries(campos)) g[c] += f(l);
  }
  return [...m.values()].map((g) => { for (const c of Object.keys(campos)) g[c] = r2(g[c]); return g; });
}

function addDias(iso, d) {
  const t = new Date(iso + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + d);
  return t.toISOString().slice(0, 10);
}

function fimDoMes(ano, mes) { // mes 1..12
  const t = new Date(Date.UTC(ano, mes, 0, 12));
  return t.toISOString().slice(0, 10);
}

// ------------------------------------------------------------------ RECEITA
function receita(linhas) {
  if (!Array.isArray(linhas)) return null;
  const vistos = new Set();
  const rows = [];
  for (const l of linhas) {
    const k = l.CODIGO + '|' + l.NOME + '|' + (l.FONTE || '');
    if (vistos.has(k)) continue; vistos.add(k); rows.push(l);
  }
  const val = (l) => ({ inicial: r2(num(l.PREVISAO_INICIAL)), previsto: r2(num(l.PREVISAO_ATUALIZADA)), arrecadado: r2(num(l.ARRECADADO_TOTAL)) });
  const nivel1 = rows.filter((l) => /^\d000\.00\.0\.0\.00$/.test(l.CODIGO));
  const tot = { inicial: 0, previsto: 0, arrecadado: 0 };
  for (const l of nivel1) { const v = val(l); tot.inicial += v.inicial; tot.previsto += v.previsto; tot.arrecadado += v.arrecadado; }
  const cat = (c) => { const l = rows.find((x) => x.CODIGO === c); return l ? val(l) : null; };
  const origens = rows
    .filter((l) => /^[1-8]\d00\.00\.0\.0\.00$/.test(l.CODIGO) && !/^\d000/.test(l.CODIGO))
    .map((l) => ({ codigo: l.CODIGO.slice(0, 4), nome: limpa(l.NOME).replace(/\.$/, ''), ...val(l) }));
  let folhas = rows.filter((l) => l.FONTE && !l.CODIGO.startsWith('9'));
  if (!folhas.length) folhas = rows.filter((l) => !/0\.0\.00$/.test(l.CODIGO) && !l.CODIGO.startsWith('9'));
  // uma receita pode aparecer uma vez por fonte de recurso: soma por código
  const porCod = new Map();
  for (const l of folhas) {
    const v = val(l);
    const g = porCod.get(l.CODIGO);
    if (g) { g.inicial += v.inicial; g.previsto += v.previsto; g.arrecadado += v.arrecadado; }
    else porCod.set(l.CODIGO, { codigo: l.CODIGO, nome: limpa(l.NOME).replace(/\s*[-–]\s*PRINCIPAL\s*$/i, '').replace(/\s+Principal$/, ''), ...v });
  }
  const principais = [...porCod.values()]
    .map((g) => ({ ...g, inicial: r2(g.inicial), previsto: r2(g.previsto), arrecadado: r2(g.arrecadado) }))
    .sort((a, b) => b.arrecadado - a.arrecadado)
    .slice(0, 20);
  return {
    total: { inicial: r2(tot.inicial), previsto: r2(tot.previsto), arrecadado: r2(tot.arrecadado) },
    correntes: cat('1000.00.0.0.00'),
    capital: cat('2000.00.0.0.00'),
    deducoes: cat('9000.00.0.0.00'),
    origens,
    principais,
  };
}

// ------------------------------------------------------------------ DESPESA
function despesa(gerais, orgaos, hojeISO) {
  if (!Array.isArray(gerais)) return null;
  const E = (l) => num(l.EMPENHADO), L = (l) => num(l.LIQUIDADO), P = (l) => num(l.PAGO);
  const tot = { empenhado: 0, liquidado: 0, pago: 0 };
  for (const l of gerais) { tot.empenhado += E(l); tot.liquidado += L(l); tot.pago += P(l); }
  let dot = { inicial: 0, atualizada: 0 };
  let porOrgao = [];
  if (Array.isArray(orgaos)) {
    porOrgao = orgaos.map((o) => ({
      codigo: o.CODIGO, nome: limpa(o.DESCRICAO),
      dotInicial: r2(num(o.DOTAC)), dotAtualizada: r2(num(o.DOTACAO_ATUALIZADA)),
      empenhado: r2(num(o.EMPENHADO)), liquidado: r2(num(o.LIQUIDADO)), pago: r2(num(o.PAGO)),
    })).sort((a, b) => b.empenhado - a.empenhado);
    for (const o of porOrgao) { dot.inicial += o.dotInicial; dot.atualizada += o.dotAtualizada; }
  }
  const campos = { empenhado: E, liquidado: L, pago: P };
  const porFuncao = agrupa(gerais, (l) => limpa(l.FUNCAONOME) || 'Não informada', campos).sort((a, b) => b.empenhado - a.empenhado);
  const porFonte = agrupa(gerais, (l) => limpa(l.FONGRUPODESC || l.DESCFONREC) || 'Não informada', campos).sort((a, b) => b.empenhado - a.empenhado).slice(0, 15);
  const porNatureza = agrupa(gerais, (l) => limpa(l.NATUREZA) || 'Não informada', campos).sort((a, b) => b.empenhado - a.empenhado).slice(0, 15);
  const porUnidade = agrupa(gerais, (l) => limpa(l.NOMELOCAL) || 'Não informada', campos).sort((a, b) => b.empenhado - a.empenhado);

  const mensal = Array.from({ length: 12 }, (_, i) => ({ mes: i + 1, empenhado: 0, anulado: 0, n: 0 }));
  for (const l of gerais) {
    const d = dataISO(l.DATAE); if (!d) continue;
    const m = mensal[parseInt(d.slice(5, 7), 10) - 1];
    const v = E(l);
    if (v < 0) m.anulado += -v; else m.empenhado += v;
    m.n += 1;
  }
  for (const m of mensal) { m.empenhado = r2(m.empenhado); m.anulado = r2(m.anulado); }

  const fornecedores = agrupa(gerais, (l) => limpa(l.CPFFORMATADO) || limpa(l.NOMEFOR), {
    empenhado: E, liquidado: L, pago: P,
  });
  const nomes = new Map();
  for (const l of gerais) { const k = limpa(l.CPFFORMATADO) || limpa(l.NOMEFOR); if (!nomes.has(k)) nomes.set(k, limpa(l.NOMEFOR)); }
  const topForn = fornecedores
    .map((f) => ({ doc: /\d/.test(f.nome) ? f.nome : '', nome: nomes.get(f.nome) || f.nome, n: f.n, empenhado: f.empenhado, liquidado: f.liquidado, pago: f.pago }))
    .sort((a, b) => b.empenhado - a.empenhado);

  const emp = (l) => ({
    data: dataISO(l.DATAE), numero: l.CODIGO, tipo: l.TPEM, chave: `${l.PKEMP}-${l.TPEM}-${l.CODIGO}`,
    fornecedor: limpa(l.NOMEFOR), doc: limpa(l.CPFFORMATADO), valor: r2(E(l)),
    unidade: limpa(l.NOMELOCAL), funcao: limpa(l.FUNCAONOME), fonte: limpa(l.FONTE_STN),
    natureza: limpa(l.NATUREZA), historico: corta(l.PRODU, 260),
    licitacao: limpa(l.DESCLICIT_DETALHESEMPENHO),
  });
  const datas = gerais.map((l) => dataISO(l.DATAE)).filter(Boolean).sort();
  const ultimaData = datas.length ? datas[datas.length - 1] : null;
  const corte = ultimaData ? addDias(ultimaData, -14) : null;
  const recentes = corte ? gerais.filter((l) => (dataISO(l.DATAE) || '') >= corte).map(emp)
    .sort((a, b) => (b.data || '').localeCompare(a.data || '') || Math.abs(b.valor) - Math.abs(a.valor)).slice(0, 300) : [];
  const maiores = gerais.filter((l) => l.TPEM !== 'AN').map(emp).sort((a, b) => b.valor - a.valor).slice(0, 40);
  const tipos = agrupa(gerais, (l) => l.TPEM, { valor: E });

  return {
    total: { dotInicial: r2(dot.inicial), dotAtualizada: r2(dot.atualizada), empenhado: r2(tot.empenhado), liquidado: r2(tot.liquidado), pago: r2(tot.pago) },
    nEmpenhos: gerais.length, ultimaData, tipos,
    porOrgao, porUnidade, porFuncao, porFonte, porNatureza, mensal,
    fornecedores: { quantidade: topForn.length, top: topForn.slice(0, 150) },
    recentes, maiores,
    _chaves: gerais.map((l) => `${l.PKEMP}-${l.TPEM}-${l.CODIGO}`),
    _porChave: Object.fromEntries(gerais.map((l) => [`${l.PKEMP}-${l.TPEM}-${l.CODIGO}`, l])),
    _emp: emp,
  };
}

// ------------------------------------------------------------------ LICITAÇÕES / CONTRATOS
function licitacoes(linhas, ano) {
  if (!Array.isArray(linhas)) return null;
  const yy = String(ano).slice(-2);
  const doAno = linhas.filter((l) => String(l.ANO).padStart(2, '0') === yy);
  const V = (l) => num(l.VALOR);
  return {
    quantidade: doAno.length,
    valor: r2(doAno.reduce((a, l) => a + V(l), 0)),
    porModalidade: agrupa(doAno, (l) => limpa(l.LICIT) || 'Não informada', { valor: V }).sort((a, b) => b.valor - a.valor),
    porSituacao: agrupa(doAno, (l) => limpa(l.SITUACAO) || 'Não informada', { valor: V }).sort((a, b) => b.n - a.n),
    lista: doAno.map((l) => ({
      data: dataISO(l.DATAE), processo: limpa(l.PROCLIC), numero: limpa(l.NUMERO), modalidade: limpa(l.LICIT),
      objeto: corta(l.DISCR, 240), situacao: limpa(l.SITUACAO), valor: r2(V(l)),
      registroPreco: l.REGISTROPRECO === 'S', carona: l.CARONA === 'S', fundamento: corta(l.ARTIGO_INCISO, 120),
    })).sort((a, b) => (b.data || '').localeCompare(a.data || '')),
  };
}

function contratos(linhas, ano, hojeISO) {
  if (!Array.isArray(linhas)) return null;
  const doAno = linhas.filter((l) => String(l.ANO) === String(ano));
  const V = (l) => num(l.VALCON);
  const mapa = (l) => ({
    numero: limpa(l.CONTRATONUM || l.CODIGO), fornecedor: limpa(l.FORNECEDOR), doc: limpa(l.INSMF),
    objeto: corta(l.OBJETO_COMPLETO || l.OBJETO, 240), valor: r2(V(l)),
    assinatura: dataISO(l.DTASSI), inicio: dataISO(l.VIGENI), fim: dataISO(l.VENCIMENTO_ATUAL || l.VIGENF),
    modalidade: limpa(l.MODALI), fundamento: limpa(l.FUNDLEGAL), processo: limpa(l.PROCLIC).replace(/^\/\s*$/, ''),
    aditado: limpa(l.ADITADO), anulado: !!limpa(l.DTANULA), encerrado: !!limpa(l.DTENCERRAMENTO),
  });
  const ativos = linhas.map(mapa).filter((c) => !c.anulado && !c.encerrado);
  const limite = addDias(hojeISO, 60);
  const vencendo = ativos.filter((c) => c.fim && c.fim >= hojeISO && c.fim <= limite).sort((a, b) => a.fim.localeCompare(b.fim));
  return {
    quantidade: doAno.length,
    valor: r2(doAno.reduce((a, l) => a + V(l), 0)),
    porModalidade: agrupa(doAno, (l) => limpa(l.MODALI) || limpa(l.FUNDLEGAL) || 'Não informada', { valor: V }).sort((a, b) => b.valor - a.valor),
    porFornecedor: agrupa(doAno, (l) => limpa(l.FORNECEDOR), { valor: V }).sort((a, b) => b.valor - a.valor).slice(0, 30),
    lista: doAno.map(mapa).sort((a, b) => (b.assinatura || '').localeCompare(a.assinatura || '')),
    vencendo,
  };
}

// ------------------------------------------------------------------ DIÁRIAS / RESTOS
function diarias(linhas) {
  if (!Array.isArray(linhas)) return null;
  const V = (l) => num(l.VALOR) - num(l.VALORANULADO);
  return {
    quantidade: linhas.length,
    total: r2(linhas.reduce((a, l) => a + V(l), 0)),
    porOrgao: agrupa(linhas, (l) => limpa(l.NOMEORGAO) || 'Não informado', { valor: V }).sort((a, b) => b.valor - a.valor),
    porFavorecido: agrupa(linhas, (l) => limpa(l.FAVORECIDO) || 'Não informado', { valor: V }).sort((a, b) => b.valor - a.valor).slice(0, 40),
    lista: linhas.map((l) => ({
      data: dataISO(l.DATA), favorecido: limpa(l.FAVORECIDO), orgao: limpa(l.NOMEORGAO), unidade: limpa(l.NOMEUNIDADE),
      valor: r2(V(l)), descricao: corta(l.DESCRICAO, 240), empenho: l.NEMPG,
    })).sort((a, b) => (b.data || '').localeCompare(a.data || '')).slice(0, 400),
  };
}

function restos(linhas) {
  if (!Array.isArray(linhas)) return null;
  const E = (l) => num(l.EMPENHADO), L = (l) => num(l.LIQUIDADO), P = (l) => num(l.PAGO);
  const t = { inscrito: 0, liquidado: 0, pago: 0 };
  for (const l of linhas) { t.inscrito += E(l); t.liquidado += L(l); t.pago += P(l); }
  return {
    inscrito: r2(t.inscrito), liquidado: r2(t.liquidado), pago: r2(t.pago), saldo: r2(t.inscrito - t.pago),
    credores: linhas.map((l) => ({ nome: limpa(l.DESCRICAO).replace(/^[\d.]+\s+/, ''), inscrito: r2(E(l)), pago: r2(P(l)), saldo: r2(E(l) - P(l)) }))
      .sort((a, b) => b.saldo - a.saldo).slice(0, 40),
  };
}

// ------------------------------------------------------------------ SICONFI
function prazoLegal(e, hojeAno) {
  const ent = (e.entregavel || '').toUpperCase();
  const ano = Number(e.exercicio), p = Number(e.periodo);
  if (/CONTAS ANUAIS|DCA/.test(ent)) return `${ano + 1}-04-30`;
  if (/MSC/.test(ent)) return null;
  const meses = { B: 2, Q: 4, S: 6, M: 1 }[String(e.periodicidade || '').toUpperCase()[0]];
  if (!meses || !p) return null;
  const mf = Math.min(p * meses, 12);
  return addDias(fimDoMes(ano, mf), 30);
}

function siconfi(s, hojeISO) {
  if (!s) return null;
  const out = { entregas: [], pendencias: [], rgf: [], rgfCamara: [], rreo: null };
  const extr = Array.isArray(s.extrato) ? s.extrato : [];
  for (const e of extr) {
    if (/MSC/i.test(e.entregavel)) continue;
    const prazo = prazoLegal(e);
    const data = e.data_status ? String(e.data_status).slice(0, 10) : null;
    let situacao = '—';
    if (prazo) situacao = !data ? (hojeISO > prazo ? 'Não entregue' : 'Prazo aberto') : (data <= prazo ? 'No prazo' : 'Atrasado');
    const atraso = prazo && data && data > prazo ? Math.round((new Date(data) - new Date(prazo)) / 864e5) : 0;
    out.entregas.push({
      exercicio: e.exercicio, relatorio: e.entregavel, periodo: e.periodo, periodicidade: e.periodicidade,
      instituicao: e.instituicao, status: e.status_relatorio, data, prazo, situacao, atraso,
    });
  }
  // Pendências: relatórios cujo prazo já passou e que não aparecem no extrato
  for (const ano of s.anos || []) {
    const doAno = out.entregas.filter((x) => Number(x.exercicio) === ano);
    const tem = (re, per, inst) => doAno.some((x) => re.test(x.relatorio) && Number(x.periodo) === per && (!inst || inst.test(x.instituicao)));
    for (let b = 1; b <= 6; b++) {
      const prazo = addDias(fimDoMes(ano, b * 2), 30);
      if (hojeISO > prazo && !tem(/Execu[çc][ãa]o Or[çc]ament[áa]ria/i, b)) out.pendencias.push({ relatorio: `RREO ${b}º bimestre/${ano}`, prazo });
    }
    const perRGF = doAno.some((x) => /Gest[ãa]o Fiscal/i.test(x.relatorio) && x.periodicidade === 'Q') ? 'Q' : 'S';
    const nP = perRGF === 'Q' ? 3 : 2, mP = perRGF === 'Q' ? 4 : 6;
    for (let p = 1; p <= nP; p++) {
      const prazo = addDias(fimDoMes(ano, p * mP), 30);
      for (const [nome, re] of [['Prefeitura', /Prefeitura/i], ['Câmara', /C[âa]mara/i]]) {
        if (hojeISO > prazo && !tem(/Gest[ãa]o Fiscal/i, p, re)) out.pendencias.push({ relatorio: `RGF ${p}º ${perRGF === 'Q' ? 'quadrimestre' : 'semestre'}/${ano} – ${nome}`, prazo });
      }
    }
  }
  out.entregas.sort((a, b) => (b.exercicio - a.exercicio) || String(a.relatorio).localeCompare(b.relatorio) || (a.periodo - b.periodo));

  const pegaRGF = (lst) => (lst || []).map((r) => {
    const L = r.linhas || [];
    const v = (cod, col) => { const x = L.find((l) => l.cod_conta === cod && (!col || col.test(l.coluna))); return x ? Number(x.valor) : null; };
    const dclPct = (() => {
      const cand = L.filter((l) => /% da DCL sobre a RCL/i.test(l.conta) && !/ANTERIOR/i.test(l.coluna));
      const x = cand.find((l) => new RegExp(`At[ée] o ${r.periodo}º`).test(l.coluna)) || cand[cand.length - 1];
      return x ? Number(x.valor) : null;
    })();
    return {
      exercicio: r.ano, periodo: r.periodo, periodicidade: r.periodicidade,
      rcl: v('ReceitaCorrenteLiquidaLimiteLegal'),
      rclAjustada: v('ReceitaCorrenteLiquidaAjustada'),
      dtp: v('DespesaComPessoalTotal', /^Valor$/i),
      dtpPct: v('DespesaComPessoalTotal', /%/),
      limiteMaxPct: v('LimiteMaximoDespesaComPessoalTotal', /%/),
      limitePrudPct: v('LimitePrudencialDespesaComPessoalTotal', /%/),
      limiteAlertaPct: v('LimiteDeAlertaDespesaComPessoalTotal', /%/),
      dclPct,
    };
  }).filter((x) => x.dtpPct !== null).sort((a, b) => (a.exercicio - b.exercicio) || (a.periodo - b.periodo));
  out.rgf = pegaRGF(s.rgfExecutivo);
  out.rgfCamara = pegaRGF(s.rgfLegislativo);

  if (s.rreo && Array.isArray(s.rreo.linhas)) {
    const L = s.rreo.linhas;
    const v = (re, col) => { const x = L.find((l) => re.test(l.conta) && col.test(l.coluna)); return x ? Number(x.valor) : null; };
    out.rreo = {
      exercicio: s.rreo.ano, bimestre: s.rreo.periodo,
      receitaPrevista: v(/^RECEITAS \(EXCETO INTRA/i, /PREVIS[ÃA]O ATUALIZADA/i),
      receitaRealizada: v(/^RECEITAS \(EXCETO INTRA/i, /^At[ée] o Bimestre/i),
      despesaDotacao: v(/^DESPESAS \(EXCETO INTRA/i, /DOTA[ÇC][ÃA]O ATUALIZADA/i),
      despesaEmpenhada: v(/^DESPESAS \(EXCETO INTRA/i, /EMPENHADAS AT[ÉE]/i),
      despesaLiquidada: v(/^DESPESAS \(EXCETO INTRA/i, /LIQUIDADAS AT[ÉE]/i),
      saudeEmpenhada: v(/^Sa[úu]de$/i, /EMPENHADAS AT[ÉE]/i),
      educacaoEmpenhada: ['Ensino Fundamental', 'Educação Infantil', 'Ensino Médio', 'Ensino Profissional', 'Ensino Superior', 'Educação de Jovens e Adultos', 'Educação Especial', 'Educação Básica', 'Demais Subfunções']
        .map((n) => v(new RegExp('^' + n + '$', 'i'), /EMPENHADAS AT[ÉE]/i) || 0).reduce((a, b) => a + b, 0) || null,
    };
  }
  return out;
}

// ------------------------------------------------------------------ PRINCIPAL
const NOMES = { '1': 'Prefeitura Municipal', '2': 'SAAE' };

export function agregar(raw, anterior) {
  const hoje = raw.hojeISO;
  const painel = {
    versao: 1,
    geradoEm: raw.geradoEm,
    exercicio: raw.ano,
    fontes: raw.status || {},
    entidades: {},
    transferencias: null,
    emendas: null,
    lrf: siconfi(raw.siconfi, hoje),
  };
  const novos = {};
  for (const [id, p] of Object.entries(raw.portal || {})) {
    if (!/^\d+$/.test(id)) continue;
    const d = despesa(p.gerais, p.orgaos, hoje);
    let novidades = null;
    if (d) {
      const antes = anterior && anterior.chaves && anterior.chaves[id] ? new Set(anterior.chaves[id]) : null;
      if (antes) {
        const lista = d._chaves.filter((k) => !antes.has(k)).map((k) => d._emp(d._porChave[k]));
        novidades = { desde: anterior.geradoEm, quantidade: lista.length, valor: r2(lista.reduce((a, x) => a + x.valor, 0)), lista: lista.sort((a, b) => Math.abs(b.valor) - Math.abs(a.valor)).slice(0, 200) };
      }
      novos[id] = d._chaves;
      delete d._chaves; delete d._porChave; delete d._emp;
    }
    painel.entidades[id] = {
      nome: NOMES[id] || `Entidade ${id}`,
      receita: receita(p.receita),
      despesa: d,
      novidades,
      licitacoes: licitacoes(p.licitacoes, raw.ano),
      contratos: contratos(p.contratos, raw.ano, hoje),
      diarias: diarias(p.diarias),
      restos: restos(p.restos),
    };
  }
  const tr = raw.portal && raw.portal.transf;
  if (Array.isArray(tr)) {
    painel.transferencias = tr.map((l) => ({
      mes: Number(l.MES), pagadora: limpa(l.ENTIDADE_PAGADORA), recebedora: limpa(l.ENTIDADE_RECEBEDORA),
      previsto: r2(num(l.PREVISTO)), repasse: r2(num(l.REPASSE)), devolucao: r2(num(l.DEVOLUCAO)), data: dataISO(l.DTLAN),
    })).sort((a, b) => a.mes - b.mes);
  }
  const em = raw.portal && raw.portal.emendas;
  if (Array.isArray(em)) {
    painel.emendas = em.map((l) => ({
      tipo: limpa(l.TIPOTRANSF), recebido: r2(num(l.RECTRANSF)), rendimentos: r2(num(l.RECAPLICACAOFINAN)),
      empenhado: r2(num(l.EMPENHADO)), liquidado: r2(num(l.LIQUIDADO)), pago: r2(num(l.PAGO)),
    }));
  }
  return { painel, chaves: novos };
}

// ------------------------------------------------------------------ RESUMO PARA O WIDGET (poucos KB)
export function resumir(p) {
  const ent = (e) => {
    if (!e || !e.despesa || !e.receita) return null;
    const d = e.despesa, r = e.receita;
    const nov = e.novidades;
    const soNovos = !!(nov && nov.quantidade);
    const itens = (soNovos ? nov.lista : d.recentes || []).slice(0, 12).map((x) => ({
      data: x.data, numero: x.numero, tipo: x.tipo, fornecedor: corta(x.fornecedor, 60), valor: x.valor,
      historico: corta(x.historico, 90), unidade: corta(x.unidade, 50),
    }));
    return {
      arrecadado: r.total.arrecadado, previsto: r.total.previsto,
      empenhado: d.total.empenhado, dotacao: d.total.dotAtualizada, liquidado: d.total.liquidado, pago: d.total.pago,
      ultimaData: d.ultimaData,
      mensal: (d.mensal || []).map((m) => m.empenhado),
      novos: nov ? { quantidade: nov.quantidade, valor: nov.valor, desde: nov.desde } : null,
      itens, itensSaoNovos: soNovos,
      vencendo: e.contratos ? e.contratos.vencendo.length : null,
    };
  };
  const rg = p.lrf && p.lrf.rgf ? p.lrf.rgf : [];
  const u = rg[rg.length - 1];
  const rot = (x) => `${x.periodo}º ${x.periodicidade === 'Q' ? 'quad' : 'sem'}/${String(x.exercicio).slice(2)}`;
  return {
    geradoEm: p.geradoEm,
    exercicio: p.exercicio,
    painel: 'https://gamalielmedeiros.github.io/painel-contas-paraisopolis/',
    pm: ent(p.entidades['1']),
    saae: ent(p.entidades['2']),
    lrf: u ? {
      dtpPct: u.dtpPct, alerta: u.limiteAlertaPct, prudencial: u.limitePrudPct, maximo: u.limiteMaxPct, periodo: rot(u),
      serie: rg.map((x) => ({ rot: rot(x), pct: x.dtpPct })),
      atrasos: (p.lrf.entregas || []).filter((x) => x.situacao === 'Atrasado' && Number(x.exercicio) >= p.exercicio - 1).length,
      pendencias: (p.lrf.pendencias || []).length,
    } : null,
  };
}
