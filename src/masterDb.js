// ============================================================
// src/masterDb.js
// Banco central multi-usuário (data/master.db):
//   - Usuários, senhas (scrypt), papéis (admin/user)
//   - Credenciais de conexão e backup cifradas em AES-256-GCM
//   - Convites com validade e revogação
//   - Migração automática e segura do banco legado (fini.db)
// ============================================================

const { DatabaseSync } = require("node:sqlite");
const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const { createCryptoHelper } = require("./crypto");
const { getDataDir, getUserDbPath, initUserSchema, getUserDb } = require("./userDb");

const INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString("hex");
  const key = crypto.scryptSync(String(plain), salt, 64).toString("hex");
  return `scrypt:${salt}:${key}`;
}

function generateInviteCode() {
  const bytes = crypto.randomBytes(8);
  let raw = "";
  for (let i = 0; i < 8; i++) {
    raw += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
  }
  return `FINI-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function createMasterStore() {
  const dataDir = getDataDir();
  const masterPath = path.join(dataDir, "master.db");
  const masterDb = new DatabaseSync(masterPath);

  masterDb.exec("PRAGMA journal_mode = WAL;");
  masterDb.exec("PRAGMA synchronous = NORMAL;");
  masterDb.exec("PRAGMA busy_timeout = 5000;");

  masterDb.exec(`
    CREATE TABLE IF NOT EXISTS master_meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      active INTEGER NOT NULL DEFAULT 1,
      onboarding_completed INTEGER NOT NULL DEFAULT 0,
      provider_type TEXT NOT NULL DEFAULT 'none',
      provider_config_enc TEXT,
      backup_config_enc TEXT,
      crypto_config_enc TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS invites (
      code TEXT PRIMARY KEY,
      label TEXT,
      created_by TEXT NOT NULL,
      used_by TEXT,
      used_at TEXT,
      expires_at TEXT,
      max_uses INTEGER NOT NULL DEFAULT 1,
      uses INTEGER NOT NULL DEFAULT 0,
      revoked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);

  // Migração segura para bancos criados antes do suporte a corretoras cripto
  try { masterDb.exec("ALTER TABLE users ADD COLUMN crypto_config_enc TEXT"); } catch (_) {}

  function getMeta(key) {
    return masterDb.prepare("SELECT value FROM master_meta WHERE key = ?").get(key)?.value || null;
  }

  function setMeta(key, value) {
    masterDb.prepare("INSERT OR REPLACE INTO master_meta (key, value) VALUES (?, ?)").run(key, String(value));
  }

  // Chave mestra para cifrar credenciais por usuário (AES-256-GCM)
  let masterKeySource = (process.env.APP_MASTER_KEY || process.env.APP_SESSION_SECRET || "").trim();
  if (!masterKeySource) {
    masterKeySource = getMeta("crypto_master_key");
    if (!masterKeySource) {
      masterKeySource = crypto.randomBytes(32).toString("hex");
      setMeta("crypto_master_key", masterKeySource);
    }
  }
  const cryptoHelper = createCryptoHelper(masterKeySource);

  function getSessionSecret() {
    const envSecret = (process.env.APP_SESSION_SECRET || "").trim();
    if (envSecret.length >= 16) return envSecret;
    const saved = getMeta("auth_session_secret");
    if (saved && saved.length >= 32) return saved;
    const novo = crypto.randomBytes(32).toString("hex");
    setMeta("auth_session_secret", novo);
    return novo;
  }

  function countUsers() {
    return Number(masterDb.prepare("SELECT COUNT(*) AS n FROM users").get().n) || 0;
  }

  function findUserById(id) {
    if (!id) return null;
    return masterDb.prepare("SELECT * FROM users WHERE id = ?").get(String(id)) || null;
  }

  function findUserByEmail(email) {
    const e = normalizeEmail(email);
    if (!e) return null;
    return masterDb.prepare("SELECT * FROM users WHERE email = ?").get(e) || null;
  }

  function listUsers() {
    return masterDb.prepare("SELECT * FROM users ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, created_at ASC").all();
  }

  function createUser({
    id,
    email,
    name,
    passwordHash,
    role = "user",
    active = 1,
    onboardingCompleted = 0,
    providerType = "none",
    providerConfig = null,
    backupConfig = null,
  }) {
    const uid = id || `u_${crypto.randomBytes(8).toString("hex")}`;
    const normEmail = normalizeEmail(email);
    const normName = String(name || "").trim();
    const provEnc = providerConfig ? cryptoHelper.encryptJson(providerConfig) : null;
    const bkpEnc = backupConfig ? cryptoHelper.encryptJson(backupConfig) : null;

    masterDb.prepare(`
      INSERT INTO users
        (id, email, name, password_hash, role, active, onboarding_completed, provider_type, provider_config_enc, backup_config_enc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      uid,
      normEmail,
      normName,
      passwordHash,
      role === "admin" ? "admin" : "user",
      active ? 1 : 0,
      onboardingCompleted ? 1 : 0,
      providerType || "none",
      provEnc,
      bkpEnc
    );
    return findUserById(uid);
  }

  function getUserProviderConfig(user) {
    if (!user || !user.provider_config_enc) return null;
    return cryptoHelper.decryptJson(user.provider_config_enc);
  }

  function getUserBackupConfig(user) {
    if (!user || !user.backup_config_enc) return null;
    return cryptoHelper.decryptJson(user.backup_config_enc);
  }

  function getUserCryptoConfig(user) {
    if (!user || !user.crypto_config_enc) return null;
    return cryptoHelper.decryptJson(user.crypto_config_enc);
  }

  function updateUserConnection(userId, { providerType, providerConfig, backupConfig, cryptoConfig, onboardingCompleted }) {
    const sets = ["updated_at = datetime('now')"];
    const params = [];

    if (providerType !== undefined) {
      sets.push("provider_type = ?");
      params.push(providerType || "none");
    }
    if (providerConfig !== undefined) {
      sets.push("provider_config_enc = ?");
      params.push(providerConfig ? cryptoHelper.encryptJson(providerConfig) : null);
    }
    if (backupConfig !== undefined) {
      sets.push("backup_config_enc = ?");
      params.push(backupConfig ? cryptoHelper.encryptJson(backupConfig) : null);
    }
    if (cryptoConfig !== undefined) {
      sets.push("crypto_config_enc = ?");
      params.push(cryptoConfig ? cryptoHelper.encryptJson(cryptoConfig) : null);
    }
    if (onboardingCompleted !== undefined) {
      sets.push("onboarding_completed = ?");
      params.push(onboardingCompleted ? 1 : 0);
    }
    params.push(String(userId));
    masterDb.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).run(...params);
    return findUserById(userId);
  }

  function updateUserProfile(userId, { name, passwordHash }) {
    const sets = ["updated_at = datetime('now')"];
    const params = [];
    if (name !== undefined && String(name).trim()) {
      sets.push("name = ?");
      params.push(String(name).trim());
    }
    if (passwordHash) {
      sets.push("password_hash = ?");
      params.push(passwordHash);
    }
    params.push(String(userId));
    masterDb.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).run(...params);
    return findUserById(userId);
  }

  function setUserActive(userId, active) {
    masterDb.prepare("UPDATE users SET active = ?, updated_at = datetime('now') WHERE id = ?").run(active ? 1 : 0, String(userId));
    return findUserById(userId);
  }

  function sanitizeUser(user) {
    if (!user) return null;
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      active: Boolean(user.active),
      onboardingCompleted: Boolean(user.onboarding_completed),
      providerType: user.provider_type || "none",
      createdAt: user.created_at,
    };
  }

  // ===== Convites =====
  function getInvite(code) {
    const clean = String(code || "").trim().toUpperCase();
    if (!clean) return null;
    return masterDb.prepare("SELECT * FROM invites WHERE code = ?").get(clean) || null;
  }

  function computeInviteStatus(inv) {
    if (!inv) return "invalido";
    if (inv.revoked) return "revogado";
    if (inv.uses >= inv.max_uses) return "usado";
    if (inv.expires_at) {
      const expMs = new Date(inv.expires_at).getTime();
      if (Number.isFinite(expMs) && Date.now() > expMs) return "expirado";
    }
    return "ativo";
  }

  function validateInvite(code) {
    const inv = getInvite(code);
    if (!inv) return { valid: false, error: "Código de convite não encontrado." };
    const status = computeInviteStatus(inv);
    if (status === "revogado") return { valid: false, error: "Este convite foi revogado." };
    if (status === "usado") return { valid: false, error: "Este convite já foi utilizado." };
    if (status === "expirado") return { valid: false, error: "Este convite expirou." };
    return {
      valid: true,
      invite: {
        code: inv.code,
        label: inv.label || null,
        expiresAt: inv.expires_at || null,
        maxUses: inv.max_uses,
        uses: inv.uses,
      },
    };
  }

  function createInvite({ createdBy, label = null, expiresDays = 7, maxUses = 1 }) {
    let code = generateInviteCode();
    let tries = 0;
    while (getInvite(code) && tries < 10) {
      code = generateInviteCode();
      tries++;
    }
    const dias = Math.max(1, Math.min(365, Number(expiresDays) || 7));
    const usos = Math.max(1, Math.min(50, Number(maxUses) || 1));
    const expiresAt = new Date(Date.now() + dias * 24 * 60 * 60 * 1000).toISOString();

    masterDb.prepare(`
      INSERT INTO invites (code, label, created_by, expires_at, max_uses)
      VALUES (?, ?, ?, ?, ?)
    `).run(code, label ? String(label).trim().slice(0, 80) : null, String(createdBy), expiresAt, usos);

    const inv = getInvite(code);
    return { ...inv, status: computeInviteStatus(inv) };
  }

  function listInvites() {
    return masterDb.prepare("SELECT * FROM invites ORDER BY created_at DESC").all().map((inv) => ({
      ...inv,
      status: computeInviteStatus(inv),
    }));
  }

  function revokeInvite(code) {
    const clean = String(code || "").trim().toUpperCase();
    const res = masterDb.prepare("UPDATE invites SET revoked = 1 WHERE code = ?").run(clean);
    return res.changes > 0;
  }

  function consumeInviteAndCreateUser({ inviteCode, name, email, passwordHash }) {
    const cleanCode = String(inviteCode || "").trim().toUpperCase();
    const normEmail = normalizeEmail(email);
    const normName = String(name || "").trim();

    masterDb.exec("BEGIN IMMEDIATE");
    try {
      const check = validateInvite(cleanCode);
      if (!check.valid) {
        masterDb.exec("ROLLBACK");
        return { ok: false, error: check.error };
      }

      const existing = masterDb.prepare("SELECT id FROM users WHERE email = ?").get(normEmail);
      if (existing) {
        masterDb.exec("ROLLBACK");
        return { ok: false, error: "Já existe uma conta com este e-mail." };
      }

      const uid = `u_${crypto.randomBytes(8).toString("hex")}`;
      masterDb.prepare(`
        INSERT INTO users (id, email, name, password_hash, role, active, onboarding_completed, provider_type)
        VALUES (?, ?, ?, ?, 'user', 1, 0, 'none')
      `).run(uid, normEmail, normName, passwordHash);

      masterDb.prepare(`
        UPDATE invites
        SET uses = uses + 1,
            used_by = ?,
            used_at = datetime('now')
        WHERE code = ?
      `).run(uid, cleanCode);

      masterDb.exec("COMMIT");

      // Inicializa o banco SQLite isolado e vazio do novo usuário
      getUserDb(uid);

      return { ok: true, user: findUserById(uid) };
    } catch (err) {
      try { masterDb.exec("ROLLBACK"); } catch { /* noop */ }
      if (String(err.message || "").includes("UNIQUE")) {
        return { ok: false, error: "Já existe uma conta com este e-mail." };
      }
      throw err;
    }
  }

  // ===== Migração automática e segura do banco legado (fini.db) =====
  function migrarLegadoSeNecessario() {
    if (countUsers() > 0) return { migrated: false, reason: "users_not_empty" };

    const envEmail = normalizeEmail(process.env.APP_AUTH_EMAIL || process.env.APP_AUTH_USER || "");
    const envHash = (process.env.APP_AUTH_PASSWORD_HASH || "").trim();
    const envPlain = (process.env.APP_AUTH_PASSWORD || "").trim();
    if (!envEmail || (!envHash && !envPlain)) {
      return { migrated: false, reason: "no_env_credentials" };
    }

    const passwordHash = envHash.startsWith("scrypt:") ? envHash : hashPassword(envPlain || envHash);
    const adminName = (process.env.APP_USER_NAME || "Administrador").trim();

    // Config Pluggy do .env legado (se preenchida)
    const clientId = (process.env.PLUGGY_CLIENT_ID || "").trim();
    const clientSecret = (process.env.PLUGGY_CLIENT_SECRET || "").trim();
    const itemIds = (process.env.PLUGGY_ITEM_ID || "").split(",").map((s) => s.trim()).filter(Boolean);
    const itemNames = (process.env.PLUGGY_ITEM_NAMES || "").split(",").map((s) => s.trim());

    let providerType = "none";
    let providerConfig = null;
    if (clientId && clientSecret && itemIds.length > 0) {
      providerType = "pluggy";
      providerConfig = {
        clientId,
        clientSecret,
        items: itemIds.map((itemId, idx) => ({
          itemId,
          name: itemNames[idx] || "",
        })),
      };
    }

    // Procura banco legado (FINI_DATA_DIR/fini.db primeiro, depois raiz do projeto)
    const customDir = (process.env.FINI_DATA_DIR || "").trim();
    const candidatos = customDir
      ? [path.join(dataDir, "fini.db")]
      : [
          path.join(__dirname, "..", "fini.db"),
          path.join(dataDir, "fini.db"),
        ];
    const legacyPath = candidatos.find((p) => fs.existsSync(p));
    const adminDbPath = getUserDbPath("admin");
    const adminDir = path.dirname(adminDbPath);

    let legacyMigrated = false;
    if (legacyPath && !fs.existsSync(adminDbPath)) {
      if (!fs.existsSync(adminDir)) fs.mkdirSync(adminDir, { recursive: true });
      const legacyDb = new DatabaseSync(legacyPath);
      try {
        legacyDb.exec("PRAGMA busy_timeout = 5000;");
        const escapedDest = adminDbPath.replace(/'/g, "''");
        legacyDb.exec(`VACUUM INTO '${escapedDest}'`);
      } finally {
        try { legacyDb.close(); } catch { /* noop */ }
      }

      // Valida integridade e garante schema atualizado (nunca apaga o original!)
      const checkDb = new DatabaseSync(adminDbPath);
      try {
        const integrity = checkDb.prepare("PRAGMA integrity_check").get();
        if (!integrity || String(integrity.integrity_check || "").toLowerCase() !== "ok") {
          throw new Error("Falha na verificação de integridade do banco migrado.");
        }
        initUserSchema(checkDb);
      } finally {
        try { checkDb.close(); } catch { /* noop */ }
      }

      setMeta("legacy_migrated_at", new Date().toISOString());
      setMeta("legacy_source_path", legacyPath);
      legacyMigrated = true;
      console.log(`[Fini] Banco legado migrado com sucesso para ${adminDbPath} (original preservado em ${legacyPath}).`);
    }

    const admin = createUser({
      id: "admin",
      email: envEmail,
      name: adminName,
      passwordHash,
      role: "admin",
      active: 1,
      onboardingCompleted: 1,
      providerType,
      providerConfig,
    });

    // Garante banco do admin inicializado mesmo se não havia legado
    getUserDb(admin.id);

    return { migrated: true, legacyMigrated, adminId: admin.id };
  }

  function close() {
    try { masterDb.close(); } catch { /* noop */ }
  }

  return {
    masterDb,
    masterPath,
    cryptoHelper,
    getSessionSecret,
    getMeta,
    setMeta,
    countUsers,
    findUserById,
    findUserByEmail,
    listUsers,
    createUser,
    getUserProviderConfig,
    getUserBackupConfig,
    getUserCryptoConfig,
    updateUserConnection,
    updateUserProfile,
    setUserActive,
    sanitizeUser,
    getInvite,
    validateInvite,
    createInvite,
    listInvites,
    revokeInvite,
    consumeInviteAndCreateUser,
    migrarLegadoSeNecessario,
    close,
  };
}

module.exports = { createMasterStore, hashPassword, normalizeEmail };
