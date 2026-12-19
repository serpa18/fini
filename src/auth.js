// ============================================================
// src/auth.js
// Autenticação por sessão HMAC-SHA256 em cookie HttpOnly,
// hash scrypt, proteção contra força bruta e headers de segurança
// ============================================================

const crypto = require("node:crypto");

const COOKIE_NAME = "fini_session";
const TTL_PADRAO_SEG = 24 * 60 * 60;       // 24 horas
const TTL_LEMBRAR_SEG = 14 * 24 * 60 * 60; // 14 dias
const MAX_TENTATIVAS = 5;
const JANELA_BLOQUEIO_MS = 15 * 60 * 1000; // 15 minutos

const PUBLIC_EXACT = new Set([
  "/api/health",
  "/api/auth/status",
  "/api/auth/login",
  "/api/auth/logout",
  "/",
  "/index.html",
  "/favicon.svg",
  "/manifest.json",
  "/sw.js",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/robots.txt",
]);

function sha256(str) {
  return crypto.createHash("sha256").update(String(str), "utf8").digest();
}

function safeEqualString(a, b) {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString("hex");
  const key = crypto.scryptSync(String(plain), salt, 64).toString("hex");
  return `scrypt:${salt}:${key}`;
}

function verifyPassword(plain, storedHash, storedPlain) {
  const input = String(plain || "");
  if (!input) return false;

  if (storedHash && String(storedHash).startsWith("scrypt:")) {
    const partes = String(storedHash).split(":");
    if (partes.length !== 3) return false;
    const [, saltHex, keyHex] = partes;
    try {
      const derived = crypto.scryptSync(input, saltHex, 64);
      const expected = Buffer.from(keyHex, "hex");
      if (derived.length !== expected.length) return false;
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  if (storedPlain) {
    return safeEqualString(input, String(storedPlain));
  }

  return false;
}

function parseCookies(header) {
  const out = {};
  if (!header || typeof header !== "string") return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function b64urlEncode(buf) {
  return Buffer.from(buf).toString("base64url");
}

function b64urlDecode(str) {
  return Buffer.from(str, "base64url").toString("utf8");
}

function obterSessionSecret(db) {
  const envSecret = (process.env.APP_SESSION_SECRET || "").trim();
  if (envSecret.length >= 16) return envSecret;

  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'auth_session_secret'").get();
    if (row && row.value && row.value.length >= 32) return row.value;
    const novo = crypto.randomBytes(32).toString("hex");
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('auth_session_secret', ?)").run(novo);
    return novo;
  } catch {
    return crypto.randomBytes(32).toString("hex");
  }
}

function assinarToken(payload, secret) {
  const body = b64urlEncode(JSON.stringify(payload));
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

function validarToken(token, secret) {
  if (!token || typeof token !== "string") return null;
  const idx = token.indexOf(".");
  if (idx <= 0) return null;
  const body = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  if (!body || !sig) return null;

  const expectedSig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const payload = JSON.parse(b64urlDecode(body));
    const agora = Math.floor(Date.now() / 1000);
    if (!payload || !payload.u || !payload.exp || payload.exp < agora) return null;
    return payload;
  } catch {
    return null;
  }
}

function extrairIp(req) {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    return xff.split(",")[0].trim();
  }
  return req.ip || "unknown";
}

function isHttpsReq(req) {
  if (process.env.COOKIE_SECURE === "true") return true;
  if (process.env.COOKIE_SECURE === "false") return false;
  if (req.protocol === "https") return true;
  const xfp = req.headers["x-forwarded-proto"];
  return typeof xfp === "string" && xfp.split(",")[0].trim().toLowerCase() === "https";
}

function registerAuth(app, db) {
  const authEmail = (process.env.APP_AUTH_EMAIL || process.env.APP_AUTH_USER || "").trim().toLowerCase();
  const passwordHash = (process.env.APP_AUTH_PASSWORD_HASH || "").trim();
  const passwordPlain = (process.env.APP_AUTH_PASSWORD || "").trim();
  const authRequired = String(process.env.APP_AUTH_REQUIRED || "").trim().toLowerCase() === "true";

  const hasCredentials = Boolean(authEmail && (passwordHash || passwordPlain));
  const authEnabled = hasCredentials;
  const sessionSecret = obterSessionSecret(db);

  // Rate limit em memória para tentativas inválidas de login
  const tentativasPorIp = new Map();

  function limparExpiradas(ip, agoraMs) {
    const info = tentativasPorIp.get(ip);
    if (!info) return null;
    if (agoraMs - info.firstAt > JANELA_BLOQUEIO_MS) {
      tentativasPorIp.delete(ip);
      return null;
    }
    return info;
  }

  function registrarFalha(ip) {
    const agoraMs = Date.now();
    const info = limparExpiradas(ip, agoraMs);
    if (!info) {
      tentativasPorIp.set(ip, { count: 1, firstAt: agoraMs });
    } else {
      info.count += 1;
    }
  }

  function checarBloqueio(ip) {
    const agoraMs = Date.now();
    const info = limparExpiradas(ip, agoraMs);
    if (!info || info.count < MAX_TENTATIVAS) return 0;
    const restanteMs = JANELA_BLOQUEIO_MS - (agoraMs - info.firstAt);
    return Math.max(1, Math.ceil(restanteMs / 60000));
  }

  // Cabeçalhos de segurança e não-indexação em todas as respostas
  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("X-Robots-Tag", "noindex, nofollow, noarchive");
    reply.header("X-Frame-Options", "DENY");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    const urlPath = String(req.url || "").split("?")[0];
    if (urlPath.startsWith("/api/")) {
      reply.header("Cache-Control", "no-store, no-cache, must-revalidate, private");
      reply.header("Pragma", "no-cache");
    }
    return payload;
  });

  // Proteção global de rotas
  app.addHook("onRequest", async (req, reply) => {
    const xfp = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
    if (
      process.env.COOKIE_SECURE === "true" &&
      xfp === "http" &&
      (req.method === "GET" || req.method === "HEAD") &&
      req.headers.host
    ) {
      return reply.code(301).redirect(`https://${req.headers.host}${req.url}`);
    }

    const urlPath = String(req.url || "").split("?")[0];

    // Fail-closed: exige credenciais configuradas se APP_AUTH_REQUIRED=true
    if (authRequired && !hasCredentials) {
      if (urlPath === "/api/health") return;
      reply.code(503);
      return reply.send({ error: "Autenticação obrigatória não configurada no servidor." });
    }

    if (!authEnabled) return;

    if (PUBLIC_EXACT.has(urlPath)) return;

    const cookies = parseCookies(req.headers.cookie);
    const session = validarToken(cookies[COOKIE_NAME], sessionSecret);
    if (!session) {
      reply.code(401);
      return reply.send({ error: "Não autenticado" });
    }
    req.authUser = session.u;
  });

  // Endpoints de autenticação
  app.get("/api/auth/status", async (req) => {
    if (!authEnabled) {
      return { authEnabled: false, authenticated: true, email: null };
    }
    const cookies = parseCookies(req.headers.cookie);
    const session = validarToken(cookies[COOKIE_NAME], sessionSecret);
    return {
      authEnabled: true,
      authenticated: Boolean(session),
      email: session ? session.u : null,
    };
  });

  app.post("/api/auth/login", async (req, reply) => {
    if (!authEnabled) {
      return { ok: true, email: null, authEnabled: false };
    }

    const ip = extrairIp(req);
    const minRestantes = checarBloqueio(ip);
    if (minRestantes > 0) {
      reply.code(429);
      return { error: `Muitas tentativas inválidas. Aguarde ${minRestantes} minuto(s).` };
    }

    const body = req.body || {};
    const email = String(body.email || body.user || "").trim().toLowerCase();
    const password = String(body.password || body.senha || "");
    const remember = Boolean(body.remember);

    const emailOk = safeEqualString(email, authEmail);
    const passOk = verifyPassword(password, passwordHash, passwordPlain);

    if (!emailOk || !passOk) {
      registrarFalha(ip);
      await new Promise((r) => setTimeout(r, 300));
      reply.code(401);
      return { error: "E-mail ou senha inválidos." };
    }

    tentativasPorIp.delete(ip);
    const agora = Math.floor(Date.now() / 1000);
    const ttl = remember ? TTL_LEMBRAR_SEG : TTL_PADRAO_SEG;
    const token = assinarToken({ u: authEmail, iat: agora, exp: agora + ttl }, sessionSecret);

    const cookieParts = [
      `${COOKIE_NAME}=${encodeURIComponent(token)}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${ttl}`,
    ];
    if (isHttpsReq(req)) cookieParts.push("Secure");

    reply.header("Set-Cookie", cookieParts.join("; "));
    return { ok: true, email: authEmail };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const cookieParts = [
      `${COOKIE_NAME}=`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      "Max-Age=0",
    ];
    if (isHttpsReq(req)) cookieParts.push("Secure");
    reply.header("Set-Cookie", cookieParts.join("; "));
    return { ok: true };
  });

  return { authEnabled };
}

registerAuth.hashPassword = hashPassword;
registerAuth.verifyPassword = verifyPassword;
module.exports = registerAuth;
