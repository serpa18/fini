// ============================================================
// src/auth.js
// Autenticação multi-usuário por sessão HMAC-SHA256 (HttpOnly),
// hash scrypt, cadastro por convite, rate-limit e headers
// ============================================================

const crypto = require("node:crypto");
const { hashPassword, normalizeEmail } = require("./masterDb");

const COOKIE_NAME = "fini_session";
const TTL_PADRAO_SEG = 24 * 60 * 60;       // 24 horas
const TTL_LEMBRAR_SEG = 14 * 24 * 60 * 60; // 14 dias
const MAX_TENTATIVAS = 5;
const MAX_TENTATIVAS_REG = 12;
const JANELA_BLOQUEIO_MS = 15 * 60 * 1000; // 15 minutos

const PUBLIC_EXACT = new Set([
  "/api/health",
  "/api/auth/status",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/register",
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

function verifyPassword(plain, storedHash) {
  const input = String(plain || "");
  if (!input || !storedHash || !String(storedHash).startsWith("scrypt:")) return false;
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
    if (!payload || !payload.uid || !payload.exp || payload.exp < agora) return null;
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

function setSessionCookie(req, reply, token, ttl) {
  const cookieParts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${ttl}`,
  ];
  if (isHttpsReq(req)) cookieParts.push("Secure");
  reply.header("Set-Cookie", cookieParts.join("; "));
}

function clearSessionCookie(req, reply) {
  const cookieParts = [
    `${COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isHttpsReq(req)) cookieParts.push("Secure");
  reply.header("Set-Cookie", cookieParts.join("; "));
}

function createRateLimiter(maxAttempts) {
  const map = new Map();
  function limpar(ip, agoraMs) {
    const info = map.get(ip);
    if (!info) return null;
    if (agoraMs - info.firstAt > JANELA_BLOQUEIO_MS) {
      map.delete(ip);
      return null;
    }
    return info;
  }
  return {
    registerFail(ip) {
      const agoraMs = Date.now();
      const info = limpar(ip, agoraMs);
      if (!info) map.set(ip, { count: 1, firstAt: agoraMs });
      else info.count += 1;
    },
    checkBlocked(ip) {
      const agoraMs = Date.now();
      const info = limpar(ip, agoraMs);
      if (!info || info.count < maxAttempts) return 0;
      return Math.max(1, Math.ceil((JANELA_BLOQUEIO_MS - (agoraMs - info.firstAt)) / 60000));
    },
    reset(ip) {
      map.delete(ip);
    },
  };
}

function isPublicPath(urlPath) {
  return PUBLIC_EXACT.has(urlPath) || urlPath.startsWith("/api/auth/invite/");
}

function registerAuth(app, masterStore, userDbManager) {
  const authRequired = String(process.env.APP_AUTH_REQUIRED || "").trim().toLowerCase() === "true";
  const sessionSecret = masterStore.getSessionSecret();

  const loginLimiter = createRateLimiter(MAX_TENTATIVAS);
  const regLimiter = createRateLimiter(MAX_TENTATIVAS_REG);

  // Cabeçalhos de segurança e não-indexação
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

  // Proteção global de rotas + injeção isolada de req.user e req.userDb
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
    const hasUsers = masterStore.countUsers() > 0;

    // Fail-closed: exige ao menos um usuário configurado se APP_AUTH_REQUIRED=true
    if (authRequired && !hasUsers) {
      if (urlPath === "/api/health") return;
      reply.code(503);
      return reply.send({ error: "Autenticação obrigatória não configurada no servidor (nenhum usuário criado)." });
    }

    if (isPublicPath(urlPath)) return;

    const cookies = parseCookies(req.headers.cookie);
    const session = validarToken(cookies[COOKIE_NAME], sessionSecret);
    if (!session) {
      reply.code(401);
      return reply.send({ error: "Não autenticado" });
    }

    const user = masterStore.findUserById(session.uid);
    if (!user || !user.active) {
      reply.code(401);
      return reply.send({ error: "Sessão inválida ou conta desativada." });
    }

    req.user = user;
    req.authUser = user.email;
    req.userDb = userDbManager.getUserDb(user.id);
  });

  app.get("/api/auth/status", async (req) => {
    const cookies = parseCookies(req.headers.cookie);
    const session = validarToken(cookies[COOKIE_NAME], sessionSecret);
    if (!session) {
      return { authEnabled: true, authenticated: false, email: null, user: null };
    }
    const user = masterStore.findUserById(session.uid);
    if (!user || !user.active) {
      return { authEnabled: true, authenticated: false, email: null, user: null };
    }
    return {
      authEnabled: true,
      authenticated: true,
      email: user.email,
      user: masterStore.sanitizeUser(user),
    };
  });

  app.post("/api/auth/login", async (req, reply) => {
    const ip = extrairIp(req);
    const minRestantes = loginLimiter.checkBlocked(ip);
    if (minRestantes > 0) {
      reply.code(429);
      return { error: `Muitas tentativas inválidas. Aguarde ${minRestantes} minuto(s).` };
    }

    const body = req.body || {};
    const email = normalizeEmail(body.email || body.user || "");
    const password = String(body.password || body.senha || "");
    const remember = Boolean(body.remember);

    const user = masterStore.findUserByEmail(email);
    const passOk = user && user.active ? verifyPassword(password, user.password_hash) : false;

    if (!user || !user.active || !passOk) {
      loginLimiter.registerFail(ip);
      await new Promise((r) => setTimeout(r, 300));
      reply.code(401);
      return { error: "E-mail ou senha inválidos." };
    }

    loginLimiter.reset(ip);
    const agora = Math.floor(Date.now() / 1000);
    const ttl = remember ? TTL_LEMBRAR_SEG : TTL_PADRAO_SEG;
    const token = assinarToken({ uid: user.id, role: user.role, iat: agora, exp: agora + ttl }, sessionSecret);

    setSessionCookie(req, reply, token, ttl);
    return { ok: true, email: user.email, user: masterStore.sanitizeUser(user) };
  });

  app.get("/api/auth/invite/:code", async (req, reply) => {
    const ip = extrairIp(req);
    const minRestantes = regLimiter.checkBlocked(ip);
    if (minRestantes > 0) {
      reply.code(429);
      return { valid: false, error: `Muitas tentativas. Aguarde ${minRestantes} minuto(s).` };
    }

    const check = masterStore.validateInvite(req.params.code);
    if (!check.valid) {
      regLimiter.registerFail(ip);
      return { valid: false, error: check.error };
    }
    return {
      valid: true,
      label: check.invite.label,
      expiresAt: check.invite.expiresAt,
    };
  });

  app.post("/api/auth/register", async (req, reply) => {
    const ip = extrairIp(req);
    const minRestantes = regLimiter.checkBlocked(ip);
    if (minRestantes > 0) {
      reply.code(429);
      return { error: `Muitas tentativas. Aguarde ${minRestantes} minuto(s).` };
    }

    const body = req.body || {};
    const inviteCode = String(body.inviteCode || body.convite || "").trim().toUpperCase();
    const name = String(body.name || body.nome || "").trim();
    const email = normalizeEmail(body.email || "");
    const password = String(body.password || body.senha || "");

    if (!inviteCode) return reply.code(400).send({ error: "Informe o código de convite." });
    if (name.length < 2) return reply.code(400).send({ error: "Informe seu nome (mínimo 2 caracteres)." });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply.code(400).send({ error: "Informe um e-mail válido." });
    if (password.length < 8) return reply.code(400).send({ error: "A senha deve ter pelo menos 8 caracteres." });

    const passwordHash = hashPassword(password);
    const created = masterStore.consumeInviteAndCreateUser({
      inviteCode,
      name,
      email,
      passwordHash,
    });

    if (!created.ok) {
      regLimiter.registerFail(ip);
      return reply.code(400).send({ error: created.error });
    }

    regLimiter.reset(ip);
    const agora = Math.floor(Date.now() / 1000);
    const ttl = TTL_LEMBRAR_SEG;
    const token = assinarToken({ uid: created.user.id, role: created.user.role, iat: agora, exp: agora + ttl }, sessionSecret);
    setSessionCookie(req, reply, token, ttl);

    return { ok: true, user: masterStore.sanitizeUser(created.user) };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    clearSessionCookie(req, reply);
    return { ok: true };
  });

  return { authEnabled: true };
}

registerAuth.hashPassword = hashPassword;
registerAuth.verifyPassword = verifyPassword;
module.exports = registerAuth;
