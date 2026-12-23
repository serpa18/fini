// ============================================================
// src/userDb.js
// Gerenciador de bancos SQLite isolados por usuário
// Caminho: <dataDir>/users/<userId>/fini.db (cache LRU)
// ============================================================

const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const fs = require("node:fs");

const USER_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_OPEN_DBS = 30;

const openCache = new Map(); // userId -> { db, path }

function getDataDir() {
  const custom = (process.env.FINI_DATA_DIR || "").trim();
  const dir = custom ? path.resolve(custom) : path.join(__dirname, "..", "data");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function assertValidUserId(userId) {
  const id = String(userId || "");
  if (!USER_ID_RE.test(id)) {
    throw new Error(`userId inválido: ${id}`);
  }
  return id;
}

function getUserDir(userId) {
  const id = assertValidUserId(userId);
  return path.join(getDataDir(), "users", id);
}

function getUserDbPath(userId) {
  return path.join(getUserDir(userId), "fini.db");
}

function initUserSchema(db) {
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA busy_timeout = 5000;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      name TEXT,
      type TEXT,
      subtype TEXT,
      balance REAL,
      status TEXT
    );
    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      account_id TEXT,
      date TEXT,
      amount REAL,
      description TEXT,
      category TEXT,
      merchant TEXT
    );
    CREATE TABLE IF NOT EXISTS credit_cards (
      id TEXT PRIMARY KEY,
      name TEXT,
      brand TEXT,
      balance REAL
    );
    CREATE TABLE IF NOT EXISTS investments (
      id TEXT PRIMARY KEY,
      name TEXT,
      type TEXT,
      balance REAL
    );
    CREATE TABLE IF NOT EXISTS bills (
      id TEXT PRIMARY KEY,
      card_id TEXT,
      due_date TEXT,
      close_date TEXT,
      total_amount REAL,
      minimum_payment REAL,
      status TEXT
    );
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS tx_manual_overrides (
      tx_id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS tx_category_rules (
      pattern TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- Orçamentos e histórico patrimonial (features.js)
    CREATE TABLE IF NOT EXISTS budgets (
      category TEXT PRIMARY KEY,
      limit_value REAL NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS wealth_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recorded_at TEXT NOT NULL,
      saldo_total REAL NOT NULL,
      investimentos REAL NOT NULL,
      patrimonio REAL NOT NULL
    );

    -- Cobranças (cobrancas.js)
    CREATE TABLE IF NOT EXISTS cob_clientes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      tipo_cobranca TEXT NOT NULL DEFAULT 'contrato',
      valor_mensal REAL NOT NULL DEFAULT 0,
      dia_cobranca INTEGER NOT NULL DEFAULT 1,
      mes_inicio TEXT,
      data_vencimento TEXT,
      observacoes TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS cob_pagamentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cliente_id INTEGER NOT NULL,
      mes TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pendente',
      pago_em TEXT,
      UNIQUE(cliente_id, mes)
    );
    CREATE TABLE IF NOT EXISTS cob_ajustes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cliente_id INTEGER NOT NULL,
      valor REAL NOT NULL,
      motivo TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS cob_valores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cliente_id INTEGER NOT NULL,
      mes TEXT NOT NULL,
      valor REAL NOT NULL,
      tipo TEXT NOT NULL DEFAULT 'pontual',
      motivo TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(cliente_id, mes, tipo)
    );
    CREATE TABLE IF NOT EXISTS cob_extras (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cliente_id INTEGER NOT NULL,
      mes TEXT NOT NULL,
      descricao TEXT,
      valor REAL NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS cob_exclusoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cliente_id INTEGER NOT NULL,
      mes TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(cliente_id, mes)
    );

    -- Carteira / Operações (carteira.js) — sempre inicia vazia para novos usuários
    CREATE TABLE IF NOT EXISTS inv_operacoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ativo TEXT NOT NULL,
      ticker_original TEXT,
      classe TEXT NOT NULL,
      tipo TEXT NOT NULL DEFAULT 'compra',
      cotas REAL NOT NULL,
      preco_unitario REAL NOT NULL,
      taxa_corretagem REAL NOT NULL DEFAULT 0,
      valor_bruto REAL NOT NULL,
      mes_ano TEXT NOT NULL,
      ordem_cronologica INTEGER DEFAULT 0,
      observacoes TEXT,
      pluggy_tx_id TEXT,
      origem TEXT DEFAULT 'manual',
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS inv_operacoes_ignoradas (
      pluggy_tx_id TEXT PRIMARY KEY
    );

    -- Proventos (proventos.js)
    CREATE TABLE IF NOT EXISTS inv_proventos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tx_id TEXT UNIQUE,
      ativo TEXT NOT NULL,
      classe TEXT NOT NULL,
      tipo TEXT NOT NULL DEFAULT 'Dividendo',
      valor REAL NOT NULL,
      cotas_base REAL,
      valor_por_cota REAL,
      data_pagamento TEXT NOT NULL,
      mes_ano TEXT NOT NULL,
      origem TEXT NOT NULL DEFAULT 'manual',
      descricao TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS inv_proventos_ignorados (
      tx_id TEXT PRIMARY KEY
    );
  `);

  const colsAcc = db.prepare("PRAGMA table_info(accounts)").all().map((c) => c.name);
  if (!colsAcc.includes("subtype")) db.exec("ALTER TABLE accounts ADD COLUMN subtype TEXT");
  if (!colsAcc.includes("status")) db.exec("ALTER TABLE accounts ADD COLUMN status TEXT");
  if (!colsAcc.includes("item_id")) db.exec("ALTER TABLE accounts ADD COLUMN item_id TEXT");
  if (!colsAcc.includes("institution")) db.exec("ALTER TABLE accounts ADD COLUMN institution TEXT");
  if (!colsAcc.includes("owner")) db.exec("ALTER TABLE accounts ADD COLUMN owner TEXT");
  if (!colsAcc.includes("holder_type")) db.exec("ALTER TABLE accounts ADD COLUMN holder_type TEXT");
  if (!colsAcc.includes("due_date")) db.exec("ALTER TABLE accounts ADD COLUMN due_date TEXT");
  if (!colsAcc.includes("close_date")) db.exec("ALTER TABLE accounts ADD COLUMN close_date TEXT");
  if (!colsAcc.includes("credit_limit")) db.exec("ALTER TABLE accounts ADD COLUMN credit_limit REAL");
  if (!colsAcc.includes("available_credit_limit")) db.exec("ALTER TABLE accounts ADD COLUMN available_credit_limit REAL");
  if (!colsAcc.includes("minimum_payment")) db.exec("ALTER TABLE accounts ADD COLUMN minimum_payment REAL");

  const colsInv = db.prepare("PRAGMA table_info(investments)").all().map((c) => c.name);
  if (!colsInv.includes("item_id")) db.exec("ALTER TABLE investments ADD COLUMN item_id TEXT");
  if (!colsInv.includes("institution")) db.exec("ALTER TABLE investments ADD COLUMN institution TEXT");
  if (!colsInv.includes("subtype")) db.exec("ALTER TABLE investments ADD COLUMN subtype TEXT");
  if (!colsInv.includes("code")) db.exec("ALTER TABLE investments ADD COLUMN code TEXT");
  if (!colsInv.includes("quantity")) db.exec("ALTER TABLE investments ADD COLUMN quantity REAL");
  if (!colsInv.includes("unit_value")) db.exec("ALTER TABLE investments ADD COLUMN unit_value REAL");
  if (!colsInv.includes("amount_original")) db.exec("ALTER TABLE investments ADD COLUMN amount_original REAL");
  if (!colsInv.includes("inv_date")) db.exec("ALTER TABLE investments ADD COLUMN inv_date TEXT");
  if (!colsInv.includes("inv_status")) db.exec("ALTER TABLE investments ADD COLUMN inv_status TEXT");

  const colsOp = db.prepare("PRAGMA table_info(inv_operacoes)").all().map((c) => c.name);
  if (!colsOp.includes("pluggy_tx_id")) db.exec("ALTER TABLE inv_operacoes ADD COLUMN pluggy_tx_id TEXT");
  if (!colsOp.includes("origem")) db.exec("ALTER TABLE inv_operacoes ADD COLUMN origem TEXT DEFAULT 'manual'");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_inv_operacoes_pluggy_tx ON inv_operacoes(pluggy_tx_id) WHERE pluggy_tx_id IS NOT NULL");

  const colsTx = db.prepare("PRAGMA table_info(transactions)").all().map((c) => c.name);
  if (!colsTx.includes("installment_number")) db.exec("ALTER TABLE transactions ADD COLUMN installment_number INTEGER");
  if (!colsTx.includes("total_installments")) db.exec("ALTER TABLE transactions ADD COLUMN total_installments INTEGER");
  if (!colsTx.includes("status")) db.exec("ALTER TABLE transactions ADD COLUMN status TEXT");
  if (!colsTx.includes("manual_category")) db.exec("ALTER TABLE transactions ADD COLUMN manual_category INTEGER DEFAULT 0");
  if (!colsTx.includes("bill_id")) db.exec("ALTER TABLE transactions ADD COLUMN bill_id TEXT");

  const colsCob = db.prepare("PRAGMA table_info(cob_clientes)").all().map((c) => c.name);
  if (!colsCob.includes("tipo_cobranca")) db.exec("ALTER TABLE cob_clientes ADD COLUMN tipo_cobranca TEXT NOT NULL DEFAULT 'contrato'");
  if (!colsCob.includes("mes_inicio")) db.exec("ALTER TABLE cob_clientes ADD COLUMN mes_inicio TEXT");
  if (!colsCob.includes("data_vencimento")) db.exec("ALTER TABLE cob_clientes ADD COLUMN data_vencimento TEXT");
  if (!colsCob.includes("observacoes")) db.exec("ALTER TABLE cob_clientes ADD COLUMN observacoes TEXT");
  if (!colsCob.includes("updated_at")) db.exec("ALTER TABLE cob_clientes ADD COLUMN updated_at TEXT");
}

function evictOldestIfNeeded() {
  while (openCache.size >= MAX_OPEN_DBS) {
    const oldestKey = openCache.keys().next().value;
    if (!oldestKey) break;
    const entry = openCache.get(oldestKey);
    openCache.delete(oldestKey);
    try { entry.db.close(); } catch { /* noop */ }
  }
}

function getUserDb(userId) {
  const id = assertValidUserId(userId);
  const dbPath = getUserDbPath(id);
  const cached = openCache.get(id);
  if (cached && cached.path === dbPath) {
    // Atualiza ordem LRU
    openCache.delete(id);
    openCache.set(id, cached);
    return cached.db;
  }
  if (cached) {
    openCache.delete(id);
    try { cached.db.close(); } catch { /* noop */ }
  }

  evictOldestIfNeeded();

  const dir = getUserDir(id);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const db = new DatabaseSync(dbPath);
  initUserSchema(db);
  openCache.set(id, { db, path: dbPath });
  return db;
}

function closeUserDb(userId) {
  const id = assertValidUserId(userId);
  const entry = openCache.get(id);
  if (!entry) return;
  openCache.delete(id);
  try { entry.db.close(); } catch { /* noop */ }
}

function closeAllUserDbs() {
  for (const [, entry] of openCache) {
    try { entry.db.close(); } catch { /* noop */ }
  }
  openCache.clear();
}

module.exports = {
  getDataDir,
  getUserDir,
  getUserDbPath,
  initUserSchema,
  getUserDb,
  closeUserDb,
  closeAllUserDbs,
  assertValidUserId,
};
