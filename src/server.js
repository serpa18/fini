require("dotenv").config();
const path = require("path");
const Fastify = require("fastify");
const cors = require("@fastify/cors");
const cron = require("node-cron");
const fastifyStatic = require("@fastify/static");
const { sync, aplicarCorrecaoHistoricaCategorias } = require("./sync");
const { monthly, ranking, assinaturas, insights, melhores, saldoTotal, transacoesRecentes, investimentos, investimentosPorInstituicao, faturas, parcelas, syncInfo } = require("./analyze");
const db = require("./db");
const registerFeatures = require("./features");
const registerCobrancas = require("./cobrancas");
const registerCarteira = require("./carteira");
const { registerProventos } = require("./proventos");
const registerBackup = require("./backup");
const registerAuth = require("./auth");

const app = Fastify({ trustProxy: true });

const corsOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
app.register(cors, {
  origin: corsOrigins.length ? corsOrigins : false,
  credentials: true,
});

// ===== Segurança e Autenticação (protege TODAS as rotas /api/* e downloads) =====
registerAuth(app, db);

app.register(fastifyStatic, {
  root: path.join(__dirname, "..", "public"),
});

app.get("/api/health", () => ({ ok: true }));
app.get("/api/monthly", (req) => monthly(req.query.ano));
app.get("/api/ranking/:mes", (req) => ranking(req.params.mes));
app.get("/api/assinaturas", () => assinaturas());
app.get("/api/insights", (req) => insights(req.query.mes));
app.get("/api/melhores", () => melhores());
app.get("/api/saldo", () => saldoTotal());
app.get("/api/transactions", (req) => transacoesRecentes(Number(req.query.limit) || 8));
app.get("/api/investimentos", () => investimentos());
app.get("/api/investimentos/instituicoes", () => investimentosPorInstituicao());
app.get("/api/faturas", () => faturas());
app.get("/api/parcelas", () => parcelas());
app.get("/api/syncinfo", () => syncInfo());
app.post("/api/sync", async () => {
  await runSync(true);
  return { ok: true };
});

// ===== Perfil: nome e avatar por instância (variáveis de ambiente) =====
app.get("/api/perfil", () => {
  const nome = (process.env.APP_USER_NAME || "Usuário").trim();
  return {
    nome,
    inicial: nome.charAt(0).toUpperCase() || "U",
  };
});

// Migração idempotente única de categorias antigas (cartão / transferências internas)
aplicarCorrecaoHistoricaCategorias();

// ===== Features: orçamento por categoria + histórico de patrimônio + regras manuais =====
const registrarSnapshot = registerFeatures(app, db, { saldoTotal, investimentos });

// ===== Cobranças: aba independente de controle de clientes =====
registerCobrancas(app, db);

// ===== Carteira: operações (compra/venda), preço médio e simulador de venda =====
const carteira = registerCarteira(app, db);

// ===== Proventos: dividendos, FIIs, JCP e aluguel BTC =====
const proventos = registerProventos(app, db, carteira);

// ===== Backup em 2 ambientes (HD Local + Google Drive) e Exportação CSV =====
const backup = registerBackup(app, db, carteira);

let syncEmAndamento = false;

async function runSync(forcar = false) {
  if (syncEmAndamento) return;
  syncEmAndamento = true;
  try {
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
    if (deveSincronizar) {
      await sync();
      proventos.importarDeTransacoes();
      await registrarSnapshot(); // grava o snapshot de patrimônio após cada sync
    }
  } catch (err) {
    console.error("Erro na sincronização:", err.message);
  } finally {
    syncEmAndamento = false;
  }
  backup.executarBackupAutomatico();
}

runSync(false);
cron.schedule("0 3 * * *", () => runSync(true));

const porta = Number(process.env.PORT) || 8181;
if (typeof PhusionPassenger !== "undefined") {
  app.listen({ port: porta })
    .then(() => console.log(`Fini rodando via Passenger na porta ${porta}`));
} else {
  app.listen({ port: porta, host: "0.0.0.0" })
    .then(() => console.log(`Fini rodando na porta ${porta}`));
}
