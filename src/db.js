const { DatabaseSync } = require("node:sqlite");
const path = require("path");
const fs = require("fs");

const candidatos = [
  path.join(__dirname, "..", "fini.db"),
  path.join(__dirname, "..", "data", "fini.db"),
];
let dbPath = candidatos.find((p) => fs.existsSync(p));
if (!dbPath) {
  const dataDir = path.join(__dirname, "..", "data");
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  dbPath = path.join(dataDir, "fini.db");
  const bkpPath = path.join(dataDir, "fini.db.bkp");
  if (fs.existsSync(bkpPath)) {
    fs.copyFileSync(bkpPath, dbPath);
  }
}

const db = new DatabaseSync(dbPath);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA synchronous = NORMAL;");
db.exec("PRAGMA busy_timeout = 5000;");

function init() {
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
  `);

  const cols = db.prepare("PRAGMA table_info(accounts)").all().map((c) => c.name);
  if (!cols.includes("subtype")) db.exec("ALTER TABLE accounts ADD COLUMN subtype TEXT");
  if (!cols.includes("status")) db.exec("ALTER TABLE accounts ADD COLUMN status TEXT");
  if (!cols.includes("item_id")) db.exec("ALTER TABLE accounts ADD COLUMN item_id TEXT");
  if (!cols.includes("institution")) db.exec("ALTER TABLE accounts ADD COLUMN institution TEXT");

  const colsInv = db.prepare("PRAGMA table_info(investments)").all().map((c) => c.name);
  if (!colsInv.includes("item_id")) db.exec("ALTER TABLE investments ADD COLUMN item_id TEXT");
  if (!colsInv.includes("institution")) db.exec("ALTER TABLE investments ADD COLUMN institution TEXT");
  if (!colsInv.includes("subtype")) db.exec("ALTER TABLE investments ADD COLUMN subtype TEXT");
  if (!colsInv.includes("code")) db.exec("ALTER TABLE investments ADD COLUMN code TEXT");

  const colTx = db.prepare("PRAGMA table_info(transactions)").all().map((c) => c.name);
  if (!colTx.includes("installment_number")) db.exec("ALTER TABLE transactions ADD COLUMN installment_number INTEGER");
  if (!colTx.includes("total_installments")) db.exec("ALTER TABLE transactions ADD COLUMN total_installments INTEGER");
  if (!colTx.includes("status")) db.exec("ALTER TABLE transactions ADD COLUMN status TEXT");
  if (!colTx.includes("manual_category")) db.exec("ALTER TABLE transactions ADD COLUMN manual_category INTEGER DEFAULT 0");
}

init();

module.exports = db;