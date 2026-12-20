// ============================================================
// src/proventos.js
// Módulo de Proventos (Dividendos, Rendimentos de FII, JCP,
// Amortizações, Cupom Tesouro e Aluguel de Ações / BTC)
// - Auto-importa lançamentos de qualquer banco/corretora (Inter, XP, Nubank, BTG, etc.)
// - Permite cadastro manual, edição, exclusão e cálculo de Yield on Cost
// ============================================================

const { classificarAtivoB3 } = require("./carteira");

const TICKER_BLACKLIST = new Set([
  "PIX", "TED", "DOC", "CDB", "LCI", "LCA", "CRA", "CRI", "FII", "ETF", "BDR",
  "BTC", "ETH", "JCP", "JSCP", "IOF", "IRRF", "TARIFA", "INTER", "DTVM",
  "PAGO", "PARA", "DATA", "NOTA", "TAXA", "CRED", "PROV", "REND", "DIV",
  "ITEM", "BANK", "PLUS", "ACAO", "ACOES", "COTA", "COTAS",
]);

function parseNumeroBR(str) {
  if (!str) return null;
  const n = parseFloat(String(str).replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function normalizarSemAcentoUpper(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .trim();
}

function extrairCotasOpcional(upper) {
  let m;
  if ((m = upper.match(/\bS\/\s*([\d.,]+)/))) return parseNumeroBR(m[1]);
  if ((m = upper.match(/([\d.,]+)\s*COTAS?\b/))) return parseNumeroBR(m[1]);
  if ((m = upper.match(/QTD\.?\s*:?\s*([\d.,]+)/))) return parseNumeroBR(m[1]);
  if ((m = upper.match(/(?:DIVIDENDOS?|RENDIMENTOS?|JUROS\s+S\/?\s*CAPITAL|JCP|JSCP|AMORTIZACAO)\s+([\d.,]+)\s+[A-Z]{4}(?:11|12|3[1-59]|[3-8])F?\b/))) {
    return parseNumeroBR(m[1]);
  }
  return null;
}

function extrairTickerB3(upper, knownTickers = []) {
  const regex = /\b([A-Z]{4}(?:11|12|3[1-59]|[3-8])F?)\b/g;
  let match;
  while ((match = regex.exec(upper)) !== null) {
    const cand = match[1].replace(/F$/, "");
    if (!TICKER_BLACKLIST.has(cand) && !/^(LCI|LCA|CDB|CRI|CRA|DEB)/.test(cand)) {
      return cand;
    }
  }
  for (const raw of knownTickers) {
    const tk = String(raw || "").trim().toUpperCase();
    if (!tk || tk.length < 4 || tk.length > 8) continue;
    const esc = tk.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`\\b${esc}\\b`).test(upper)) return tk;
  }
  return null;
}

function extrairProventoDeTransacao(tx, knownTickers = []) {
  const amount = Number(tx.amount) || 0;
  if (amount <= 0) return null;
  const desc = String(tx.description || "").trim();
  const upper = normalizarSemAcentoUpper(desc);

  // Evita classificar resgates/vendas/transferências como provento
  if (/\b(RESGATE|VENDA|APLICACAO|COMPRA|ESTORNO|CASHBACK|REEMBOLSO)\b/.test(upper)) {
    return null;
  }

  let m;
  // ---- Padrões clássicos XP Investimentos (preservados 100%) ----
  if ((m = upper.match(/DIVIDENDOS DE CLIENTES\s+([A-Z0-9]+)\s+S\/\s*([\d.,]+)/))) {
    const info = classificarAtivoB3(m[1]);
    return {
      ativo: info.ativo,
      classe: info.classe,
      tipo: "Dividendo",
      cotas_base: parseNumeroBR(m[2]),
    };
  }
  if ((m = upper.match(/RENDIMENTOS DE CLIENTES\s+([A-Z0-9]+)\s+S\/\s*([\d.,]+)/))) {
    const info = classificarAtivoB3(m[1]);
    return {
      ativo: info.ativo,
      classe: info.classe,
      tipo: "Rendimento",
      cotas_base: parseNumeroBR(m[2]),
    };
  }
  if ((m = upper.match(/JUROS S\/\s*CAPITAL DE CLIENTES\s+([A-Z0-9]+)\s+S\/\s*([\d.,]+)/))) {
    const info = classificarAtivoB3(m[1]);
    return {
      ativo: info.ativo,
      classe: info.classe,
      tipo: "JCP",
      cotas_base: parseNumeroBR(m[2]),
    };
  }
  if ((m = upper.match(/AMORTIZACAO\s+BR([A-Z]{4})[A-Z0-9]*\s+S\/\s*([\d.,]+)/))) {
    const prefix = m[1];
    const tickerMatch = knownTickers.find((t) => t.startsWith(prefix)) || (prefix + "11");
    const info = classificarAtivoB3(tickerMatch);
    return {
      ativo: info.ativo,
      classe: info.classe,
      tipo: "Amortização",
      cotas_base: parseNumeroBR(m[2]),
    };
  }
  if (upper.includes("TESOURO DIRETO") && (upper.includes("JUROS") || upper.includes("REPASSE") || upper.includes("CUPOM"))) {
    return {
      ativo: "Tesouro Direto",
      classe: "Tesouro",
      tipo: "Cupom Tesouro",
      cotas_base: null,
    };
  }
  if ((m = upper.match(/TAXA DE REMUNERACAO BTC\s+([A-Z0-9]+)/))) {
    const prefix = m[1];
    const tickerMatch = knownTickers.find((t) => t.startsWith(prefix)) || prefix;
    const info = classificarAtivoB3(tickerMatch);
    return {
      ativo: info.ativo,
      classe: info.classe,
      tipo: "Aluguel BTC",
      cotas_base: null,
    };
  }

  // ---- Padrões universais (Banco Inter, Nubank, BTG, Rico, Clear, Itaú, Santander, Sicredi) ----
  const ticker = extrairTickerB3(upper, knownTickers);
  const cotas = extrairCotasOpcional(upper);

  // JCP / JSCP
  if (/(JUROS SOBRE CAPITAL|JUROS S\/?\s*CAP|\bJCP\b|\bJSCP\b)/.test(upper)) {
    const info = ticker ? classificarAtivoB3(ticker) : { ativo: "JCP", classe: "Ações" };
    return { ativo: info.ativo, classe: info.classe, tipo: "JCP", cotas_base: cotas };
  }

  // Dividendos
  if (/(\bDIVIDENDOS?\b|PAGAMENTO DE DIVIDEND|CREDITO DE DIVIDEND|PROV\.?\s*DIV)/.test(upper)) {
    const info = ticker ? classificarAtivoB3(ticker) : { ativo: "Dividendos", classe: "Ações" };
    return { ativo: info.ativo, classe: info.classe, tipo: "Dividendo", cotas_base: cotas };
  }

  // Amortização
  if (/\bAMORTIZACAO\b/.test(upper)) {
    const brMatch = upper.match(/\bBR([A-Z]{4})[A-Z0-9]*\b/);
    const tk = ticker || (brMatch ? (knownTickers.find((t) => t.startsWith(brMatch[1])) || brMatch[1] + "11") : "Amortização");
    const info = classificarAtivoB3(tk);
    return { ativo: info.ativo, classe: info.classe, tipo: "Amortização", cotas_base: cotas };
  }

  // Aluguel de Ações / Empréstimo de Ativos / BTC
  if (/(ALUGUEL DE ACOES|EMPRESTIMO DE ATIVOS|REMUNERACAO BTC|TAXA DE DOADOR)/.test(upper)) {
    const info = ticker ? classificarAtivoB3(ticker) : { ativo: "Aluguel BTC", classe: "Ações" };
    return { ativo: info.ativo, classe: info.classe, tipo: "Aluguel BTC", cotas_base: cotas };
  }

  // Rendimentos (FII / Fiagro / Renda) — evita falso positivo de rendimento automático de conta/poupança
  if (/(\bRENDIMENTOS?\b|DISTRIBUICAO DE REND|REND\.?\s*FII|CREDITO REND)/.test(upper)) {
    const ehRendimentoInvest = Boolean(ticker) || /\b(FII|FIAGRO|FUNDO|PROVENTO|INTER DTVM|B3|CORRETORA)\b/.test(upper);
    if (ehRendimentoInvest) {
      const info = ticker ? classificarAtivoB3(ticker) : { ativo: "Rendimento FII", classe: "Fundo Imobiliário" };
      return { ativo: info.ativo, classe: info.classe, tipo: "Rendimento", cotas_base: cotas };
    }
  }

  // Genérico "PROVENTO(S)" acompanhado de ticker B3
  if (/\bPROVENTOS?\b/.test(upper) && ticker) {
    const info = classificarAtivoB3(ticker);
    const tipo = info.classe === "Fundo Imobiliário" ? "Rendimento" : "Dividendo";
    return { ativo: info.ativo, classe: info.classe, tipo, cotas_base: cotas };
  }

  return null;
}

function registerProventos(app, carteiraHelpers = {}) {
  function obterTickersConhecidos(db) {
    const set = new Set();
    try {
      db.prepare("SELECT DISTINCT ativo FROM inv_operacoes").all().forEach((r) => {
        if (r.ativo) set.add(String(r.ativo).toUpperCase());
      });
    } catch (_) {}
    try {
      db.prepare("SELECT DISTINCT code, name FROM investments WHERE COALESCE(balance, 0) > 0").all().forEach((r) => {
        if (r.code) set.add(String(r.code).toUpperCase());
        if (r.name) set.add(String(r.name).toUpperCase());
      });
    } catch (_) {}
    return [...set];
  }

  function deduplicarProventosPluggy(db) {
    const rows = db.prepare(
      "SELECT id, tx_id, ativo, tipo, valor, cotas_base, data_pagamento FROM inv_proventos WHERE origem = 'pluggy' ORDER BY id ASC"
    ).all();
    if (rows.length < 2) return 0;

    const activeTxIds = new Set(db.prepare("SELECT id FROM transactions").all().map((r) => r.id));
    const grupos = new Map();
    for (const r of rows) {
      const key = `${String(r.ativo || "").toUpperCase()}|${String(r.data_pagamento || "")}|${Number(r.valor || 0).toFixed(2)}`;
      if (!grupos.has(key)) grupos.set(key, []);
      grupos.get(key).push(r);
    }

    const toDelete = [];
    for (const list of grupos.values()) {
      if (list.length < 2) continue;
      const scored = list.map((r) => {
        let score = 0;
        if (r.tx_id && activeTxIds.has(r.tx_id)) score += 4;
        if (r.tx_id && !String(r.tx_id).startsWith("invtx:")) score += 2;
        if (r.cotas_base !== null && Number(r.cotas_base) > 0) score += 2;
        if (r.tipo && r.tipo !== "Rendimento") score += 1;
        return { r, score };
      });
      scored.sort((a, b) => (b.score - a.score) || (a.r.id - b.r.id));
      for (let i = 1; i < scored.length; i++) {
        toDelete.push(scored[i].r.id);
      }
    }

    if (!toDelete.length) return 0;
    const del = db.prepare("DELETE FROM inv_proventos WHERE id = ?");
    db.exec("BEGIN");
    try {
      for (const id of toDelete) del.run(id);
      db.exec("COMMIT");
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch (_) {}
      throw err;
    }
    console.log(`Deduplicação de proventos: ${toDelete.length} registro(s) duplicado(s) removido(s)`);
    return toDelete.length;
  }

  function importarDeTransacoes(db) {
    const knownTickers = obterTickersConhecidos(db);
    const ignorados = new Set(
      db.prepare("SELECT tx_id FROM inv_proventos_ignorados").all().map((r) => r.tx_id)
    );
    const txs = db.prepare(
      "SELECT id, date, amount, description FROM transactions WHERE amount > 0 ORDER BY date ASC"
    ).all();

    const ins = db.prepare(`
      INSERT OR IGNORE INTO inv_proventos
        (tx_id, ativo, classe, tipo, valor, cotas_base, valor_por_cota, data_pagamento, mes_ano, origem, descricao)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pluggy', ?)
    `);
    const chkTxId = db.prepare("SELECT 1 FROM inv_proventos WHERE tx_id = ? LIMIT 1");
    const chkProvSem = db.prepare(
      "SELECT id, tx_id, cotas_base FROM inv_proventos WHERE UPPER(ativo) = UPPER(?) AND data_pagamento = ? AND ABS(valor - ?) < 0.02 LIMIT 1"
    );
    const updCotas = db.prepare(`
      UPDATE inv_proventos
      SET cotas_base = ?, valor_por_cota = ?
      WHERE tx_id = ? AND origem = 'pluggy' AND cotas_base IS NULL
    `);
    const updCotasById = db.prepare(`
      UPDATE inv_proventos
      SET cotas_base = ?, valor_por_cota = ?
      WHERE id = ? AND origem = 'pluggy' AND cotas_base IS NULL
    `);
    const upgradeInvTx = db.prepare(`
      UPDATE inv_proventos
      SET tx_id = ?, tipo = ?, cotas_base = COALESCE(?, cotas_base), valor_por_cota = COALESCE(?, valor_por_cota), descricao = COALESCE(?, descricao)
      WHERE id = ?
    `);

    let inseridos = 0;
    db.exec("BEGIN");
    try {
      for (const tx of txs) {
        if (ignorados.has(tx.id)) continue;
        const parsed = extrairProventoDeTransacao(tx, knownTickers);
        if (!parsed) continue;
        const dataPag = String(tx.date || "").slice(0, 10) || new Date().toISOString().slice(0, 10);
        const mesAno = dataPag.slice(0, 7);
        const valor = Number(tx.amount) || 0;
        const vpc = parsed.cotas_base ? Number((valor / parsed.cotas_base).toFixed(6)) : null;

        if (chkTxId.get(tx.id)) {
          if (parsed.cotas_base) updCotas.run(parsed.cotas_base, vpc, tx.id);
          continue;
        }

        const existente = chkProvSem.get(parsed.ativo, dataPag, valor);
        if (existente) {
          if (String(existente.tx_id || "").startsWith("invtx:")) {
            upgradeInvTx.run(tx.id, parsed.tipo, parsed.cotas_base, vpc, tx.description || null, existente.id);
          } else if (parsed.cotas_base && !existente.cotas_base) {
            updCotasById.run(parsed.cotas_base, vpc, existente.id);
          }
          continue;
        }

        const r = ins.run(
          tx.id,
          parsed.ativo,
          parsed.classe,
          parsed.tipo,
          valor,
          parsed.cotas_base,
          vpc,
          dataPag,
          mesAno,
          tx.description || null
        );
        if (r.changes > 0) inseridos++;
      }
      db.exec("COMMIT");
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch (_) {}
      throw err;
    }
    deduplicarProventosPluggy(db);
    return inseridos;
  }

  function calcularProventos(db, anoFiltro = null) {
    const todos = db.prepare(`
      SELECT * FROM inv_proventos
      ORDER BY data_pagamento DESC, id DESC
    `).all();

    const hoje = new Date();
    const anoAtual = String(hoje.getFullYear());
    const mesAtual = `${anoAtual}-${String(hoje.getMonth() + 1).padStart(2, "0")}`;
    const d12m = new Date(hoje.getFullYear(), hoje.getMonth() - 11, 1);
    const mes12mInicio = `${d12m.getFullYear()}-${String(d12m.getMonth() + 1).padStart(2, "0")}`;

    // Posições atuais da carteira para cálculo de Yield on Cost
    let posicoes = [];
    let custoTotalCarteira = 0;
    if (typeof carteiraHelpers.calcularCarteira === "function") {
      try {
        const cart = carteiraHelpers.calcularCarteira(db, true);
        posicoes = cart.posicoes || [];
        custoTotalCarteira = cart.resumo?.custoTotalCarteira || 0;
      } catch (_) {}
    }

    const posMap = {};
    for (const p of posicoes) {
      posMap[String(p.ativo || "").toUpperCase()] = p;
    }

    const listaFiltrada = anoFiltro && anoFiltro !== "todos"
      ? todos.filter((p) => (p.mes_ano || "").startsWith(String(anoFiltro)))
      : todos;

    let totalGeral = 0;
    let totalAno = 0;
    let total12m = 0;
    let mesAtualValor = 0;
    const porMesMap = {};
    const porAtivoMap = {};
    const porTipoMap = {};

    for (const p of todos) {
      const val = Number(p.valor) || 0;
      totalGeral += val;
      if ((p.mes_ano || "").startsWith(anoAtual)) totalAno += val;
      if (p.mes_ano >= mes12mInicio) total12m += val;
      if (p.mes_ano === mesAtual) mesAtualValor += val;
    }

    for (const p of listaFiltrada) {
      const val = Number(p.valor) || 0;
      const m = p.mes_ano || String(p.data_pagamento || "").slice(0, 7);
      if (m) {
        if (!porMesMap[m]) {
          porMesMap[m] = { mes: m, total: 0, Rendimento: 0, Dividendo: 0, JCP: 0, Outros: 0 };
        }
        porMesMap[m].total += val;
        if (porMesMap[m][p.tipo] !== undefined) porMesMap[m][p.tipo] += val;
        else porMesMap[m].Outros += val;
      }

      const k = String(p.ativo || "").toUpperCase();
      if (!porAtivoMap[k]) {
        const pos = posMap[k];
        porAtivoMap[k] = {
          ativo: p.ativo,
          classe: pos?.classe || p.classe,
          totalRecebido: 0,
          recebido12m: 0,
          qtdPagamentos: 0,
          ultimoPagamento: p.data_pagamento,
          ultimoValor: val,
          custoAtual: pos && pos.emCarteira ? pos.custoTotal : 0,
          cotasAtuais: pos && pos.emCarteira ? pos.cotas : 0,
          precoMedio: pos ? pos.precoMedio : 0,
          emCarteira: !!(pos && pos.emCarteira),
        };
      }
      porAtivoMap[k].totalRecebido += val;
      if (p.mes_ano >= mes12mInicio) porAtivoMap[k].recebido12m += val;
      porAtivoMap[k].qtdPagamentos += 1;
      if (p.data_pagamento > porAtivoMap[k].ultimoPagamento) {
        porAtivoMap[k].ultimoPagamento = p.data_pagamento;
        porAtivoMap[k].ultimoValor = val;
      }

      porTipoMap[p.tipo] = (porTipoMap[p.tipo] || 0) + val;
    }

    const porMes = Object.values(porMesMap).sort((a, b) => a.mes.localeCompare(b.mes));
    const porAtivo = Object.values(porAtivoMap)
      .map((a) => ({
        ...a,
        yocPeriodoPct: a.custoAtual > 0 ? (a.totalRecebido / a.custoAtual) * 100 : null,
        yoc12mPct: a.custoAtual > 0 ? (a.recebido12m / a.custoAtual) * 100 : null,
      }))
      .sort((a, b) => b.totalRecebido - a.totalRecebido);

    const totalFiltrado = listaFiltrada.reduce((s, x) => s + (Number(x.valor) || 0), 0);
    const mesesComProvento = porMes.length || 1;
    const mediaMensalPeriodo = totalFiltrado / mesesComProvento;
    const ultimoMes = porMes.length ? porMes[porMes.length - 1] : null;
    const yocCarteira12mPct = custoTotalCarteira > 0 ? (total12m / custoTotalCarteira) * 100 : 0;

    const anosDisponiveis = [...new Set(todos.map((p) => (p.mes_ano || "").slice(0, 4)).filter(Boolean))]
      .sort()
      .reverse();
    const ativosDisponiveis = [...new Set([
      ...todos.map((p) => p.ativo),
      ...posicoes.map((p) => p.ativo),
    ])].sort((a, b) => a.localeCompare(b, "pt-BR"));

    return {
      anoFiltro: anoFiltro || "todos",
      resumo: {
        totalGeral,
        totalFiltrado,
        totalAno,
        total12m,
        mesAtualValor,
        mediaMensalPeriodo,
        ultimoMes,
        custoTotalCarteira,
        yocCarteira12mPct,
        qtdAtivosPagantes: porAtivo.length,
        totalRegistros: listaFiltrada.length,
      },
      porTipo: Object.entries(porTipoMap).map(([tipo, total]) => ({ tipo, total })).sort((a, b) => b.total - a.total),
      porMes,
      porAtivo,
      lancamentos: listaFiltrada,
      anosDisponiveis,
      ativosDisponiveis,
    };
  }

  function mapaTotalPorAtivo(db) {
    const rows = db.prepare("SELECT UPPER(ativo) AS k, SUM(valor) AS total FROM inv_proventos GROUP BY k").all();
    const m = {};
    for (const r of rows) m[r.k] = r.total || 0;
    return m;
  }

  // GET /api/proventos?ano=todos|2026
  app.get("/api/proventos", async (req) => {
    return calcularProventos(req.userDb, req.query.ano || "todos");
  });

  // POST /api/proventos/sincronizar -> re-escaneia transactions do Pluggy
  app.post("/api/proventos/sincronizar", async (req) => {
    const db = req.userDb;
    const novos = importarDeTransacoes(db);
    const total = Number(db.prepare("SELECT COUNT(*) AS n FROM inv_proventos").get().n) || 0;
    return { ok: true, novos, total };
  });

  // POST /api/proventos -> cria provento manual
  app.post("/api/proventos", async (req, reply) => {
    const db = req.userDb;
    const body = req.body || {};
    const rawAtivo = String(body.ativo || "").trim();
    const valor = Number(body.valor);
    const dataPag = String(body.data_pagamento || "").trim();
    const tipo = String(body.tipo || "Dividendo").trim() || "Dividendo";

    if (!rawAtivo) return reply.code(400).send({ error: "Informe o ativo (ex: MXRF11, PETR4)." });
    if (!Number.isFinite(valor) || valor <= 0) return reply.code(400).send({ error: "Informe um valor maior que zero." });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dataPag)) return reply.code(400).send({ error: "Data inválida (YYYY-MM-DD)." });

    const info = classificarAtivoB3(rawAtivo, body.classe || null);
    const cotasBase = body.cotas_base !== undefined && body.cotas_base !== "" && Number(body.cotas_base) > 0
      ? Number(body.cotas_base)
      : null;
    const vpc = cotasBase ? Number((valor / cotasBase).toFixed(6)) : null;
    const mesAno = dataPag.slice(0, 7);
    const desc = (body.descricao || "").trim() || null;

    const r = db.prepare(`
      INSERT INTO inv_proventos
        (ativo, classe, tipo, valor, cotas_base, valor_por_cota, data_pagamento, mes_ano, origem, descricao)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?)
    `).run(info.ativo, info.classe, tipo, valor, cotasBase, vpc, dataPag, mesAno, desc);

    return { ok: true, id: Number(r.lastInsertRowid) };
  });

  // PUT /api/proventos/:id -> edita provento
  app.put("/api/proventos/:id", async (req, reply) => {
    const db = req.userDb;
    const id = Number(req.params.id);
    const atual = db.prepare("SELECT * FROM inv_proventos WHERE id = ?").get(id);
    if (!atual) return reply.code(404).send({ error: "Provento não encontrado." });

    const body = req.body || {};
    const rawAtivo = body.ativo !== undefined ? String(body.ativo).trim() : atual.ativo;
    const valor = body.valor !== undefined ? Number(body.valor) : atual.valor;
    const dataPag = body.data_pagamento !== undefined ? String(body.data_pagamento).trim() : atual.data_pagamento;
    const tipo = body.tipo !== undefined ? String(body.tipo).trim() : atual.tipo;

    if (!rawAtivo || !Number.isFinite(valor) || valor <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(dataPag)) {
      return reply.code(400).send({ error: "Dados inválidos para atualizar provento." });
    }

    const info = classificarAtivoB3(rawAtivo, body.classe || atual.classe);
    const cotasBase = body.cotas_base !== undefined
      ? (body.cotas_base !== "" && Number(body.cotas_base) > 0 ? Number(body.cotas_base) : null)
      : atual.cotas_base;
    const vpc = cotasBase ? Number((valor / cotasBase).toFixed(6)) : null;
    const mesAno = dataPag.slice(0, 7);
    const desc = body.descricao !== undefined ? (String(body.descricao).trim() || null) : atual.descricao;

    db.prepare(`
      UPDATE inv_proventos
      SET ativo = ?, classe = ?, tipo = ?, valor = ?, cotas_base = ?, valor_por_cota = ?,
          data_pagamento = ?, mes_ano = ?, descricao = ?
      WHERE id = ?
    `).run(info.ativo, info.classe, tipo, valor, cotasBase, vpc, dataPag, mesAno, desc, id);

    return { ok: true, id };
  });

  // DELETE /api/proventos/:id -> exclui provento (e se veio do Pluggy, evita re-importar)
  app.delete("/api/proventos/:id", async (req) => {
    const db = req.userDb;
    const id = Number(req.params.id);
    const atual = db.prepare("SELECT tx_id FROM inv_proventos WHERE id = ?").get(id);
    if (atual && atual.tx_id) {
      db.prepare("INSERT OR IGNORE INTO inv_proventos_ignorados (tx_id) VALUES (?)").run(atual.tx_id);
    }
    db.prepare("DELETE FROM inv_proventos WHERE id = ?").run(id);
    return { ok: true };
  });

  return {
    importarDeTransacoes,
    calcularProventos,
    mapaTotalPorAtivo,
  };
}

module.exports = { registerProventos, extrairProventoDeTransacao };
