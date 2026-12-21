const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const Fastify = require("fastify");
const cors = require("@fastify/cors");
const cron = require("node-cron");
const fastifyStatic = require("@fastify/static");

const { createMasterStore } = require("./masterDb");
const userDbManager = require("./userDb");
const { syncUser, aplicarCorrecaoHistoricaCategorias } = require("./sync");
const { syncCryptoForUser, hasCryptoConfigured } = require("./cryptoExchanges");
const {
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
  faturasResumo,
  syncInfo,
} = require("./analyze");
const registerFeatures = require("./features");
const registerCobrancas = require("./cobrancas");
const registerCarteira = require("./carteira");
const { registerProventos } = require("./proventos");
const registerBackup = require("./backup");
const registerAuth = require("./auth");
const registerUsersRoutes = require("./usersRoutes");

function createApp({ autoSyncOnBoot = true, enableCron = true } = {}) {
  const app = Fastify({ trustProxy: true });
  const masterStore = createMasterStore();

  // Migração automática e idempotente do banco legado (fini.db) + credenciais do .env
  masterStore.migrarLegadoSeNecessario();

  const corsOrigins = (process.env.CORS_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  app.register(cors, {
    origin: corsOrigins.length ? corsOrigins : false,
    credentials: true,
  });

  // ===== Autenticação multi-usuário + injeção isolada de req.user / req.userDb =====
  registerAuth(app, masterStore, userDbManager);

  app.register(fastifyStatic, {
    root: path.join(__dirname, "..", "public"),
  });

  // ===== Rotas de leitura (sempre isoladas em req.userDb) =====
  app.get("/api/health", () => ({ ok: true }));
  app.get("/api/monthly", (req) => monthly(req.userDb, req.query.ano));
  app.get("/api/ranking/:mes", (req) => ranking(req.userDb, req.params.mes));
  app.get("/api/assinaturas", (req) => assinaturas(req.userDb));
  app.get("/api/insights", (req) => insights(req.userDb, req.query.mes));
  app.get("/api/melhores", (req) => melhores(req.userDb));
  app.get("/api/saldo", (req) => saldoTotal(req.userDb));
  app.get("/api/transactions", (req) => transacoesRecentes(req.userDb, Number(req.query.limit) || 8));
  app.get("/api/investimentos", (req) => investimentos(req.userDb));
  app.get("/api/investimentos/instituicoes", (req) => investimentosPorInstituicao(req.userDb));
  app.get("/api/faturas", (req) => faturas(req.userDb));
  app.get("/api/faturas/resumo", (req) => faturasResumo(req.userDb, { ano: req.query.ano, cardId: req.query.cartao }));
  app.get("/api/syncinfo", (req) => syncInfo(req.userDb));

  // ===== Perfil do usuário autenticado =====
  app.get("/api/perfil", (req) => {
    const u = req.user;
    const nome = (u && u.name ? u.name : "Usuário").trim();
    return {
      id: u.id,
      nome,
      email: u.email,
      role: u.role,
      onboardingCompleted: Boolean(u.onboarding_completed),
      providerType: u.provider_type || "none",
      inicial: nome.charAt(0).toUpperCase() || "U",
    };
  });

  // ===== Módulos de negócio (todos usam req.userDb) =====
  const registrarSnapshot = registerFeatures(app, { saldoTotal, investimentos });
  registerCobrancas(app);
  const carteira = registerCarteira(app);
  const proventos = registerProventos(app, carteira);
  const backup = registerBackup(app, masterStore, userDbManager, carteira);

  // ===== Sincronização isolada por usuário (sem bloqueio global) =====
  const syncEmAndamento = new Set();

  async function runSyncForUser(userId, forcar = false) {
    if (syncEmAndamento.has(userId)) {
      return { skipped: true, reason: "Sincronização já em andamento." };
    }
    const user = masterStore.findUserById(userId);
    if (!user || !user.active) {
      return { skipped: true, reason: "Usuário inativo ou não encontrado." };
    }
    const provType = user.provider_type || "none";
    const pluggyConfig = provType === "pluggy" ? masterStore.getUserProviderConfig(user) : null;
    const cryptoConfig = masterStore.getUserCryptoConfig(user);
    const hasPluggy = provType === "pluggy" && Boolean(pluggyConfig?.clientId && pluggyConfig?.clientSecret);
    const hasCrypto = hasCryptoConfigured(cryptoConfig);

    syncEmAndamento.add(userId);
    try {
      const db = userDbManager.getUserDb(userId);
      if (!hasPluggy && !hasCrypto) {
        if (forcar) {
          const cleanRes = await syncCryptoForUser(db, null);
          if (cleanRes.removedCount > 0) {
            await registrarSnapshot(db);
            return { skipped: false, totalAccounts: 0, txCount: 0, investmentsCount: 0, notices: cleanRes.notices, summary: cleanRes.summary };
          }
        }
        return { skipped: true, reason: "Nenhuma conexão bancária ou cripto configurada." };
      }

      aplicarCorrecaoHistoricaCategorias(db);

      let deveSincronizar = forcar;
      if (!deveSincronizar) {
        const lastRaw = db.prepare("SELECT value FROM meta WHERE key = 'last_sync_at'").get()?.value;
        if (!lastRaw) {
          deveSincronizar = true;
        } else {
          const decorridoMs = Date.now() - new Date(lastRaw).getTime();
          deveSincronizar = !Number.isFinite(decorridoMs) || decorridoMs > 15 * 60 * 1000;
        }
      }

      if (!deveSincronizar) return { skipped: true, reason: "Sincronizado recentemente." };

      let totalAccounts = 0;
      let txCount = 0;
      let investmentsCount = 0;
      const notices = [];
      const summary = [];

      if (hasPluggy) {
        const res = await syncUser(db, pluggyConfig);
        if (res && !res.skipped) {
          totalAccounts += res.totalAccounts || 0;
          txCount += res.txCount || 0;
          investmentsCount += res.investmentsCount || 0;
          if (Array.isArray(res.notices)) notices.push(...res.notices);
          if (Array.isArray(res.summary)) summary.push(...res.summary);
        }
        proventos.importarDeTransacoes(db);
      }

      const cryptoRes = await syncCryptoForUser(db, cryptoConfig);
      investmentsCount += cryptoRes.investmentsCount || 0;
      if (Array.isArray(cryptoRes.notices)) notices.push(...cryptoRes.notices);
      if (Array.isArray(cryptoRes.summary)) summary.push(...cryptoRes.summary);

      const syncedAt = new Date().toISOString();
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?,?)").run("last_sync_at", syncedAt);
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?,?)").run("last_sync_summary", JSON.stringify({ syncedAt, items: summary }));

      await registrarSnapshot(db);
      return { skipped: false, totalAccounts, txCount, investmentsCount, notices, summary };
    } catch (err) {
      console.error(`[Sync ${userId}] Erro:`, err.message);
      return { skipped: false, error: err.message };
    } finally {
      syncEmAndamento.delete(userId);
    }
  }

  async function runSyncAllUsers(forcar = false) {
    const users = masterStore.listUsers().filter((u) => u.active);
    for (const u of users) {
      const hasCrypto = hasCryptoConfigured(masterStore.getUserCryptoConfig(u));
      if ((u.provider_type || "none") === "pluggy" || hasCrypto) {
        await runSyncForUser(u.id, forcar);
      }
    }
    await backup.executarBackupAutomaticoServidor();
  }

  app.post("/api/sync", async (req, reply) => {
    const res = await runSyncForUser(req.user.id, true);
    if (res && res.error) {
      return reply.code(502).send({ ok: false, error: res.error });
    }
    return { ok: true, ...res };
  });

  app.post("/api/carteira/sincronizar", async (req, reply) => {
    const res = await runSyncForUser(req.user.id, true);
    if (res && res.error) {
      return reply.code(502).send({ ok: false, error: res.error });
    }
    const totalOperacoes = Number(req.userDb.prepare("SELECT COUNT(*) AS n FROM inv_operacoes").get().n) || 0;
    return { ok: true, ...res, totalOperacoes };
  });

  // ===== Rotas de configurações do usuário e administração =====
  registerUsersRoutes(app, masterStore, userDbManager, { runSyncForUser });

  // Encerramento limpo
  app.addHook("onClose", async () => {
    userDbManager.closeAllUserDbs();
    masterStore.close();
  });

  if (autoSyncOnBoot) {
    runSyncAllUsers(false);
  }
  if (enableCron) {
    cron.schedule("0 3 * * *", () => runSyncAllUsers(true));
  }

  return { app, masterStore, userDbManager, runSyncForUser, runSyncAllUsers, backup };
}

if (process.env.FINI_SKIP_AUTO_START !== "1") {
  const { app } = createApp({ autoSyncOnBoot: true, enableCron: true });
  const porta = Number(process.env.PORT) || 8181;
  if (typeof PhusionPassenger !== "undefined") {
    app.listen({ port: porta })
      .then(() => console.log(`Fini multi-usuário rodando via Passenger na porta ${porta}`));
  } else {
    app.listen({ port: porta, host: "0.0.0.0" })
      .then(() => console.log(`Fini multi-usuário rodando na porta ${porta}`));
  }
}

module.exports = { createApp };
