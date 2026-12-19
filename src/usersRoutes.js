// ============================================================
// src/usersRoutes.js
// Rotas de perfil/conexão do usuário (/api/me/*)
// e administração de usuários & convites (/api/admin/*)
// ============================================================

const fs = require("node:fs");
const { hashPassword } = require("./masterDb");
const { verifyPassword } = require("./auth");
const { testPluggyConnection, normalizePluggyItems } = require("./pluggy");

function requireAdmin(req, reply) {
  if (!req.user || req.user.role !== "admin") {
    reply.code(403).send({ error: "Acesso restrito ao administrador." });
    return false;
  }
  return true;
}

module.exports = function registerUsersRoutes(app, masterStore, userDbManager, { runSyncForUser }) {
  // ===== CONFIGURAÇÕES DO PRÓPRIO USUÁRIO =====

  app.get("/api/me/connection", async (req) => {
    const user = masterStore.findUserById(req.user.id);
    const prov = masterStore.getUserProviderConfig(user) || {};
    const bkp = masterStore.getUserBackupConfig(user) || {};
    const items = normalizePluggyItems(prov);

    return {
      providerType: user.provider_type || "none",
      onboardingCompleted: Boolean(user.onboarding_completed),
      pluggy: {
        clientId: prov.clientId || "",
        hasClientSecret: Boolean(prov.clientSecret),
        items,
      },
      backup: {
        webhookUrl: bkp.webhookUrl || "",
        hasWebhookToken: Boolean(bkp.webhookToken),
      },
    };
  });

  app.post("/api/me/connection/test", async (req, reply) => {
    const body = req.body || {};
    const user = masterStore.findUserById(req.user.id);
    const saved = masterStore.getUserProviderConfig(user) || {};

    const clientId = String(body.clientId ?? saved.clientId ?? "").trim();
    const incomingSecret = String(body.clientSecret ?? "").trim();
    const clientSecret = incomingSecret || String(saved.clientSecret || "").trim();
    const items = normalizePluggyItems(body.items ? { items: body.items } : {
      itemIds: body.itemIds,
      itemNames: body.itemNames,
    });

    if (!clientId || !clientSecret) {
      return reply.code(400).send({ ok: false, error: "Informe Client ID e Client Secret da Pluggy." });
    }
    if (items.length === 0) {
      return reply.code(400).send({ ok: false, error: "Adicione ao menos um Item ID para testar." });
    }

    const result = await testPluggyConnection({ clientId, clientSecret, items });
    return result;
  });

  app.put("/api/me/connection", async (req, reply) => {
    const body = req.body || {};
    const user = masterStore.findUserById(req.user.id);
    const savedProv = masterStore.getUserProviderConfig(user) || {};
    const savedBkp = masterStore.getUserBackupConfig(user) || {};

    const providerType = body.providerType === "pluggy" ? "pluggy" : (body.providerType === "none" ? "none" : (user.provider_type || "none"));

    let nextProvConfig = savedProv;
    if (body.providerType === "pluggy") {
      const clientId = String(body.clientId ?? savedProv.clientId ?? "").trim();
      const incomingSecret = String(body.clientSecret ?? "").trim();
      const clientSecret = incomingSecret || String(savedProv.clientSecret || "").trim();
      const items = normalizePluggyItems(body.items ? { items: body.items } : {
        itemIds: body.itemIds,
        itemNames: body.itemNames,
      });

      if (!clientId || !clientSecret) {
        return reply.code(400).send({ error: "Client ID e Client Secret da Pluggy são obrigatórios." });
      }
      if (items.length === 0) {
        return reply.code(400).send({ error: "Adicione ao menos um banco (Item ID)." });
      }

      nextProvConfig = { clientId, clientSecret, items };
    } else if (body.providerType === "none" && body.clearPluggy === true) {
      nextProvConfig = null;
    }

    // Webhook pessoal do Google Drive (opcional)
    let nextBkpConfig = undefined;
    if (body.backupWebhookUrl !== undefined || body.backupWebhookToken !== undefined) {
      const webhookUrl = String(body.backupWebhookUrl ?? savedBkp.webhookUrl ?? "").trim();
      const incomingToken = String(body.backupWebhookToken ?? "").trim();
      if (!webhookUrl) {
        nextBkpConfig = null;
      } else {
        if (!/^https:\/\/script\.google\.com\//i.test(webhookUrl) && !/^https:\/\//i.test(webhookUrl)) {
          return reply.code(400).send({ error: "A URL do webhook precisa começar com https://." });
        }
        const sameUrl = webhookUrl === String(savedBkp.webhookUrl || "").trim();
        const webhookToken = incomingToken || (sameUrl ? String(savedBkp.webhookToken || "").trim() : "");
        nextBkpConfig = { webhookUrl, webhookToken };
      }
    }

    const updated = masterStore.updateUserConnection(user.id, {
      providerType,
      providerConfig: body.providerType !== undefined ? nextProvConfig : undefined,
      backupConfig: nextBkpConfig,
      onboardingCompleted: true,
    });

    let synced = false;
    let syncError = null;
    if (body.providerType === "pluggy" && body.syncNow !== false && typeof runSyncForUser === "function") {
      try {
        const res = await runSyncForUser(updated.id, true);
        synced = Boolean(res && !res.skipped);
        if (res && res.error) syncError = res.error;
      } catch (err) {
        syncError = err.message;
      }
    }

    return {
      ok: true,
      synced,
      syncError,
      user: masterStore.sanitizeUser(updated),
    };
  });

  app.put("/api/me/profile", async (req, reply) => {
    const body = req.body || {};
    const user = masterStore.findUserById(req.user.id);
    const name = body.name !== undefined ? String(body.name).trim() : user.name;
    if (name.length < 2) {
      return reply.code(400).send({ error: "O nome deve ter pelo menos 2 caracteres." });
    }

    let passwordHash = undefined;
    if (body.newPassword) {
      const currentPassword = String(body.currentPassword || "");
      const newPassword = String(body.newPassword || "");
      if (!verifyPassword(currentPassword, user.password_hash)) {
        return reply.code(400).send({ error: "Senha atual incorreta." });
      }
      if (newPassword.length < 8) {
        return reply.code(400).send({ error: "A nova senha deve ter pelo menos 8 caracteres." });
      }
      passwordHash = hashPassword(newPassword);
    }

    const updated = masterStore.updateUserProfile(user.id, { name, passwordHash });
    return { ok: true, user: masterStore.sanitizeUser(updated) };
  });

  // ===== ADMINISTRAÇÃO: USUÁRIOS E CONVITES (ZERO DADO FINANCEIRO) =====

  app.get("/api/admin/users", async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const users = masterStore.listUsers().map((u) => {
      let dbSizeBytes = 0;
      try {
        const dbPath = userDbManager.getUserDbPath(u.id);
        if (fs.existsSync(dbPath)) dbSizeBytes = fs.statSync(dbPath).size;
      } catch { /* noop */ }
      return {
        ...masterStore.sanitizeUser(u),
        dbSizeBytes,
      };
    });
    return { users };
  });

  app.patch("/api/admin/users/:id", async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const targetId = String(req.params.id || "");
    const target = masterStore.findUserById(targetId);
    if (!target) return reply.code(404).send({ error: "Usuário não encontrado." });

    const body = req.body || {};
    if (target.id === req.user.id && body.active === false) {
      return reply.code(400).send({ error: "Você não pode desativar sua própria conta de administrador." });
    }

    const updated = masterStore.setUserActive(target.id, Boolean(body.active));
    return { ok: true, user: masterStore.sanitizeUser(updated) };
  });

  app.get("/api/admin/invites", async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    return { invites: masterStore.listInvites() };
  });

  app.post("/api/admin/invites", async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const body = req.body || {};
    const invite = masterStore.createInvite({
      createdBy: req.user.id,
      label: body.label || null,
      expiresDays: body.expiresDays || 7,
      maxUses: body.maxUses || 1,
    });
    return { ok: true, invite };
  });

  app.delete("/api/admin/invites/:code", async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const ok = masterStore.revokeInvite(req.params.code);
    if (!ok) return reply.code(404).send({ error: "Convite não encontrado." });
    return { ok: true };
  });
};
