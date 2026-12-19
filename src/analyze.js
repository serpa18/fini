// ============================================================
// src/analyze.js
// Consultas analíticas sobre o banco SQLite isolado do usuário
// ============================================================

function monthly(db, ano) {
  let rows;
  if (ano) {
    rows = db.prepare(
      `SELECT strftime('%Y-%m', date) AS mes,
              SUM(CASE WHEN amount > 0 AND category <> 'Transferências' THEN amount ELSE 0 END) AS ganhos,
              SUM(CASE WHEN amount < 0 AND category <> 'Transferências' THEN -amount ELSE 0 END) AS gastos
       FROM transactions
       WHERE strftime('%Y', date) = ?
       GROUP BY mes ORDER BY mes DESC`
    ).all(String(ano));
  } else {
    rows = db.prepare(
      `SELECT strftime('%Y-%m', date) AS mes,
              SUM(CASE WHEN amount > 0 AND category <> 'Transferências' THEN amount ELSE 0 END) AS ganhos,
              SUM(CASE WHEN amount < 0 AND category <> 'Transferências' THEN -amount ELSE 0 END) AS gastos
       FROM transactions GROUP BY mes ORDER BY mes DESC`
    ).all();
  }
  return rows.map((r) => ({ ...r, saldo: r.ganhos - r.gastos }));
}

function ranking(db, mes) {
  return db.prepare(
    `SELECT category, SUM(-amount) AS total
     FROM transactions
     WHERE amount < 0 AND category <> 'Transferências' AND strftime('%Y-%m', date) = ?
     GROUP BY category ORDER BY total DESC`
  ).all(mes);
}

function assinaturas(db) {
  return db.prepare(
    `SELECT description, COUNT(*) AS vezes, SUM(-amount) AS total
     FROM transactions
     WHERE amount < 0 AND category = 'Assinaturas'
     GROUP BY description HAVING vezes >= 2`
  ).all();
}

function insights(db, mes) {
  const lista = monthly(db);
  const m = mes ? lista.find((r) => r.mes === mes) : lista[0];
  if (!m) return [];
  const rank = ranking(db, m.mes);
  const top = rank[0];
  const taxaPoupanca = m.ganhos > 0 ? Math.round((m.saldo / m.ganhos) * 100) : 0;
  return {
    mes: m.mes,
    ganhos: m.ganhos,
    gastos: m.gastos,
    saldo: m.saldo,
    taxaPoupanca,
    maiorGasto: top ? { categoria: top.category, total: top.total } : null,
  };
}

function melhores(db) {
  const lista = monthly(db);
  if (!lista.length) {
    return { maiorGanho: null, picoGastos: null, poupancaAno: 0, ano: new Date().getFullYear() };
  }
  const maiorGanho = lista.reduce((a, b) => (b.ganhos > a.ganhos ? b : a));
  const picoGastos = lista.reduce((a, b) => (b.gastos > a.gastos ? b : a));
  const anoAtual = new Date().getFullYear();
  const doAno = lista.filter((m) => m.mes.startsWith(String(anoAtual)));
  const poupancaAno = doAno.reduce((s, m) => s + m.saldo, 0);
  return {
    maiorGanho: { mes: maiorGanho.mes, valor: maiorGanho.ganhos },
    picoGastos: { mes: picoGastos.mes, valor: picoGastos.gastos },
    poupancaAno,
    ano: anoAtual,
  };
}

function saldoPorInstituicao(db) {
  return db.prepare(
    `SELECT COALESCE(institution, name) AS instituicao,
            SUM(balance) AS total,
            COUNT(*) AS contas
     FROM accounts
     WHERE UPPER(COALESCE(type, '')) NOT LIKE '%CREDIT%'
       AND UPPER(COALESCE(subtype, '')) <> 'CREDIT_CARD'
     GROUP BY instituicao
     ORDER BY total DESC`
  ).all();
}

function saldoTotal(db) {
  const row = db.prepare(
    `SELECT SUM(balance) AS total
     FROM accounts
     WHERE UPPER(COALESCE(type, '')) NOT LIKE '%CREDIT%'
       AND UPPER(COALESCE(subtype, '')) <> 'CREDIT_CARD'`
  ).get();
  const tipos = db.prepare(
    `SELECT subtype, COUNT(*) AS n
     FROM accounts
     WHERE UPPER(COALESCE(type, '')) NOT LIKE '%CREDIT%'
       AND UPPER(COALESCE(subtype, '')) <> 'CREDIT_CARD'
     GROUP BY subtype`
  ).all();
  return { total: row.total || 0, contas: tipos, instituicoes: saldoPorInstituicao(db) };
}

function investimentosPorInstituicao(db) {
  return db.prepare(
    `SELECT COALESCE(institution, name) AS instituicao,
            SUM(balance) AS total,
            COUNT(*) AS ativos
     FROM investments
     WHERE COALESCE(balance, 0) > 0
     GROUP BY instituicao
     ORDER BY total DESC`
  ).all();
}

function transacoesRecentes(db, limit = 8) {
  return db.prepare(
    `SELECT id, date, amount, description, category, merchant, COALESCE(manual_category, 0) AS manual_category
     FROM transactions
     ORDER BY date DESC
     LIMIT ?`
  ).all(limit);
}

function investimentos(db) {
  return db.prepare(
    `SELECT id, name, type, subtype, code, balance, institution, quantity, unit_value, amount_original, inv_date
     FROM investments
     WHERE COALESCE(balance, 0) > 0
     ORDER BY balance DESC`
  ).all();
}

function faturas(db) {
  return db.prepare(
    `SELECT b.id, b.card_id, ac.name AS cartao, b.due_date, b.total_amount, b.minimum_payment, b.status
     FROM bills b
     LEFT JOIN accounts ac ON ac.id = b.card_id
     WHERE b.due_date IS NULL OR date(b.due_date) >= date('now')
     ORDER BY b.due_date ASC`
  ).all();
}

function syncInfo(db) {
  const rows = db.prepare("SELECT key, value FROM meta").all();
  const meta = {};
  for (const r of rows) meta[r.key] = r.value;

  const consents = Object.keys(meta).filter((k) => k.startsWith("consent_")).map((k) => meta[k]).sort();
  const statuses = Object.keys(meta).filter((k) => k.startsWith("status_")).map((k) => meta[k]);

  let lastSyncSummary = null;
  if (meta.last_sync_summary) {
    try { lastSyncSummary = JSON.parse(meta.last_sync_summary); } catch { lastSyncSummary = null; }
  }

  return {
    lastSyncAt: meta.last_sync_at || null,
    consentExpiresAt: consents.length ? consents[0] : null,
    statuses,
    itens: consents.length,
    lastSyncSummary,
  };
}

module.exports = {
  monthly,
  ranking,
  assinaturas,
  insights,
  melhores,
  saldoTotal,
  transacoesRecentes,
  investimentos,
  investimentosPorInstituicao,
  faturas,
  syncInfo,
};
