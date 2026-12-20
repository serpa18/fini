// ============================================================
// src/cryptoExchanges.js
// Integração somente leitura com corretoras de cripto por usuário:
//   - Binance (Spot + Simple Earn Flexível/Bloqueado + Funding)
//   - Mercado Bitcoin (API v4: authorize + accounts + balances + tickers)
// Zero dependências externas (fetch nativo + node:crypto).
// ============================================================

const crypto = require("node:crypto");

const BINANCE_BASES = ["https://api.binance.com", "https://api1.binance.com"];
const MB_BASE = "https://api.mercadobitcoin.net";
const DUST_BRL_MIN = 1.0;

function hasCryptoConfigured(cryptoConfig) {
  if (!cryptoConfig || typeof cryptoConfig !== "object") return false;
  const binOk = Boolean(cryptoConfig.binance?.apiKey && cryptoConfig.binance?.apiSecret);
  const mbOk = Boolean(cryptoConfig.mercadoBitcoin?.apiKey && cryptoConfig.mercadoBitcoin?.apiSecret);
  return binOk || mbOk;
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { ok: res.ok, status: res.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

// ===== Preços públicos Binance (conversão para BRL) =====
async function fetchBinancePublicPrices() {
  const priceMap = new Map();
  let lastErr = null;
  for (const base of BINANCE_BASES) {
    try {
      const r = await fetchJsonWithTimeout(`${base}/api/v3/ticker/price`, {}, 12000);
      if (r.ok && Array.isArray(r.json)) {
        for (const it of r.json) {
          const p = Number(it.price);
          if (it.symbol && Number.isFinite(p) && p > 0) {
            priceMap.set(String(it.symbol).toUpperCase(), p);
          }
        }
        return priceMap;
      }
      lastErr = new Error(`Binance tickers HTTP ${r.status}`);
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr) throw lastErr;
  return priceMap;
}

function converterParaBrl(symbol, priceMap) {
  const sym = String(symbol || "").toUpperCase().trim();
  if (!sym) return null;
  if (sym === "BRL") return 1;
  if (!(priceMap instanceof Map) || priceMap.size === 0) return null;

  const direct = priceMap.get(`${sym}BRL`);
  if (direct && direct > 0) return direct;

  if (["USDT", "USDC", "FDUSD", "BUSD"].includes(sym)) {
    const stableBrl = priceMap.get(`${sym}BRL`) || priceMap.get("USDTBRL");
    return stableBrl && stableBrl > 0 ? stableBrl : null;
  }

  const usdtBrl = priceMap.get("USDTBRL");
  const pairUsdt = priceMap.get(`${sym}USDT`);
  if (pairUsdt && usdtBrl) return pairUsdt * usdtBrl;

  const fdusdBrl = priceMap.get("FDUSDBRL") || usdtBrl;
  const pairFdusd = priceMap.get(`${sym}FDUSD`);
  if (pairFdusd && fdusdBrl) return pairFdusd * fdusdBrl;

  const usdcBrl = priceMap.get("USDCBRL") || usdtBrl;
  const pairUsdc = priceMap.get(`${sym}USDC`);
  if (pairUsdc && usdcBrl) return pairUsdc * usdcBrl;

  const btcBrl = priceMap.get("BTCBRL") || (priceMap.get("BTCUSDT") && usdtBrl ? priceMap.get("BTCUSDT") * usdtBrl : null);
  const pairBtc = priceMap.get(`${sym}BTC`);
  if (pairBtc && btcBrl) return pairBtc * btcBrl;

  return null;
}

// ===== Binance (API assinada HMAC-SHA256) =====
function formatarErroBinance(status, json, text) {
  const code = json?.code;
  const msg = json?.msg || text || `HTTP ${status}`;
  if (code === -2015 || String(msg).toLowerCase().includes("invalid api-key")) {
    return `Binance: API Key/Secret inválida, sem permissão 'Enable Reading' ou bloqueada por IP (${msg}).`;
  }
  if (code === -1021) {
    return `Binance: erro de relógio (timestamp) na requisição (${msg}).`;
  }
  return `Binance (HTTP ${status}${code ? ` / ${code}` : ""}): ${msg}`;
}

async function binanceSignedRequest(method, apiPath, params = {}, { apiKey, apiSecret }) {
  const fullParams = {
    ...params,
    recvWindow: 10000,
    timestamp: Date.now(),
  };
  const qs = Object.keys(fullParams)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(fullParams[k]))}`)
    .join("&");
  const signature = crypto
    .createHmac("sha256", String(apiSecret))
    .update(qs)
    .digest("hex");

  const url = `${BINANCE_BASES[0]}${apiPath}?${qs}&signature=${signature}`;
  const r = await fetchJsonWithTimeout(
    url,
    {
      method,
      headers: {
        "X-MBX-APIKEY": String(apiKey),
      },
    },
    15000
  );
  if (!r.ok) {
    throw new Error(formatarErroBinance(r.status, r.json, r.text));
  }
  return r.json;
}

async function fetchBinanceAssets({ apiKey, apiSecret }) {
  if (!apiKey || !apiSecret) {
    throw new Error("Informe API Key e API Secret da Binance.");
  }
  const creds = { apiKey: String(apiKey).trim(), apiSecret: String(apiSecret).trim() };
  const totals = new Map();
  const addQty = (rawSym, rawQty) => {
    const sym = String(rawSym || "").toUpperCase().trim();
    const qty = Number(rawQty) || 0;
    if (!sym || !Number.isFinite(qty) || qty <= 0) return;
    totals.set(sym, (totals.get(sym) || 0) + qty);
  };

  // 1) Spot account (obrigatório — valida credencial)
  const spot = await binanceSignedRequest("GET", "/api/v3/account", { omitZeroBalances: "true" }, creds);

  // 2) Simple Earn Flexible (opcional, evita contagem dupla com tokens LD* no Spot)
  let earnFlexOk = false;
  const notices = [];
  try {
    const flex = await binanceSignedRequest("GET", "/sapi/v1/simple-earn/flexible/position", { size: 100 }, creds);
    earnFlexOk = true;
    for (const row of flex?.rows || []) {
      addQty(row.asset, row.totalAmount);
    }
  } catch (err) {
    notices.push(`Simple Earn Flexível: ${err.message}`);
  }

  // Soma saldos Spot (ignorando LD* quando Earn Flexível foi lido com sucesso)
  for (const b of spot?.balances || []) {
    const free = Number(b.free) || 0;
    const locked = Number(b.locked) || 0;
    const qty = free + locked;
    if (qty <= 0) continue;
    const asset = String(b.asset || "").toUpperCase().trim();
    if (asset.startsWith("LD") && asset.length > 2) {
      if (earnFlexOk) continue;
      addQty(asset.slice(2), qty);
    } else {
      addQty(asset, qty);
    }
  }

  // 3) Simple Earn Locked (opcional)
  try {
    const locked = await binanceSignedRequest("GET", "/sapi/v1/simple-earn/locked/position", { size: 100 }, creds);
    for (const row of locked?.rows || []) {
      addQty(row.asset, row.amount);
    }
  } catch (err) {
    notices.push(`Simple Earn Bloqueado: ${err.message}`);
  }

  // 4) Funding Wallet (opcional)
  try {
    const funding = await binanceSignedRequest("POST", "/sapi/v1/asset/get-funding-asset", { needBtcValuation: "false" }, creds);
    if (Array.isArray(funding)) {
      for (const f of funding) {
        const qty = (Number(f.free) || 0) + (Number(f.locked) || 0) + (Number(f.freeze) || 0) + (Number(f.withdrawing) || 0);
        addQty(f.asset, qty);
      }
    }
  } catch (err) {
    notices.push(`Funding: ${err.message}`);
  }

  const priceMap = await fetchBinancePublicPrices();
  const assets = [];
  for (const [code, quantity] of totals.entries()) {
    const unitBrl = converterParaBrl(code, priceMap);
    if (!unitBrl || unitBrl <= 0) continue;
    const balanceBrl = Number((quantity * unitBrl).toFixed(2));
    if (balanceBrl < DUST_BRL_MIN) continue;
    assets.push({
      code,
      quantity,
      unitValue: Number(unitBrl.toFixed(6)),
      balance: balanceBrl,
    });
  }
  assets.sort((a, b) => b.balance - a.balance);
  return { assets, notices };
}

async function testBinanceConnection({ apiKey, apiSecret }) {
  try {
    const { assets, notices } = await fetchBinanceAssets({ apiKey, apiSecret });
    const totalBrl = Number(assets.reduce((s, a) => s + a.balance, 0).toFixed(2));
    return {
      ok: true,
      exchange: "Binance",
      assetsCount: assets.length,
      totalBrl,
      assetsPreview: assets.slice(0, 8),
      notices,
    };
  } catch (err) {
    return { ok: false, exchange: "Binance", error: err.message };
  }
}

// ===== Mercado Bitcoin (API v4) =====
async function fetchMercadoBitcoinTickers(symbols) {
  const tickerMap = new Map();
  const nonBrl = [...new Set(symbols.map((s) => String(s || "").toUpperCase().trim()).filter((s) => s && s !== "BRL"))];
  if (!nonBrl.length) return tickerMap;

  const pairs = nonBrl.map((s) => `${s}-BRL`).join(",");
  try {
    const r = await fetchJsonWithTimeout(`${MB_BASE}/api/v4/tickers?symbols=${encodeURIComponent(pairs)}`, {}, 12000);
    if (r.ok && Array.isArray(r.json)) {
      for (const t of r.json) {
        const pair = String(t.pair || "").toUpperCase();
        const baseSym = pair.endsWith("-BRL") ? pair.slice(0, -4) : pair;
        const price = Number(t.last) || Number(t.buy) || Number(t.open) || 0;
        if (baseSym && price > 0) tickerMap.set(baseSym, price);
      }
    }
  } catch {
    // fallback via Binance public prices abaixo
  }
  return tickerMap;
}

async function fetchMercadoBitcoinAssets({ apiKey, apiSecret }) {
  if (!apiKey || !apiSecret) {
    throw new Error("Informe API Key e API Secret do Mercado Bitcoin (API v4).");
  }
  const authRes = await fetchJsonWithTimeout(
    `${MB_BASE}/api/v4/authorize`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        login: String(apiKey).trim(),
        password: String(apiSecret).trim(),
      }),
    },
    15000
  );
  if (!authRes.ok || !authRes.json?.access_token) {
    const msg = authRes.json?.message || authRes.json?.error || authRes.text || `HTTP ${authRes.status}`;
    throw new Error(`Mercado Bitcoin: falha na autenticação (${msg}). Verifique sua API Key e Secret v4.`);
  }
  const token = authRes.json.access_token;
  const authHeader = { Authorization: `Bearer ${token}` };

  const accRes = await fetchJsonWithTimeout(`${MB_BASE}/api/v4/accounts`, { headers: authHeader }, 15000);
  if (!accRes.ok) {
    const msg = accRes.json?.message || accRes.text || `HTTP ${accRes.status}`;
    throw new Error(`Mercado Bitcoin: erro ao listar contas (${msg}).`);
  }
  const accounts = Array.isArray(accRes.json)
    ? accRes.json
    : (accRes.json?.accounts || accRes.json?.items || []);
  if (!accounts.length) {
    return { assets: [], notices: ["Nenhuma conta encontrada na API v4 do Mercado Bitcoin."] };
  }

  const totals = new Map();
  for (const acc of accounts) {
    const accId = acc?.id || acc?.accountId;
    if (!accId) continue;
    const balRes = await fetchJsonWithTimeout(
      `${MB_BASE}/api/v4/accounts/${encodeURIComponent(String(accId))}/balances`,
      { headers: authHeader },
      15000
    );
    if (!balRes.ok) {
      throw new Error(`Mercado Bitcoin: erro ao buscar saldos da conta (${balRes.json?.message || `HTTP ${balRes.status}`}).`);
    }
    const list = Array.isArray(balRes.json) ? balRes.json : (balRes.json?.balances || balRes.json?.items || []);
    for (const b of list) {
      const sym = String(b.symbol || b.asset || "").toUpperCase().trim();
      const qty = b.total !== undefined && b.total !== null
        ? Number(b.total)
        : (Number(b.available || 0) + Number(b.on_hold || 0));
      if (!sym || !Number.isFinite(qty) || qty <= 0) continue;
      totals.set(sym, (totals.get(sym) || 0) + qty);
    }
  }

  const symbols = [...totals.keys()];
  const mbPrices = await fetchMercadoBitcoinTickers(symbols);
  let binancePrices = null;

  const assets = [];
  for (const [code, quantity] of totals.entries()) {
    let unitBrl = code === "BRL" ? 1 : (mbPrices.get(code) || null);
    if (!unitBrl) {
      if (!binancePrices) {
        try { binancePrices = await fetchBinancePublicPrices(); } catch { binancePrices = new Map(); }
      }
      unitBrl = converterParaBrl(code, binancePrices);
    }
    if (!unitBrl || unitBrl <= 0) continue;
    const balanceBrl = Number((quantity * unitBrl).toFixed(2));
    if (balanceBrl < DUST_BRL_MIN) continue;
    assets.push({
      code,
      quantity,
      unitValue: Number(unitBrl.toFixed(6)),
      balance: balanceBrl,
    });
  }
  assets.sort((a, b) => b.balance - a.balance);
  return { assets, notices: [] };
}

async function testMercadoBitcoinConnection({ apiKey, apiSecret }) {
  try {
    const { assets, notices } = await fetchMercadoBitcoinAssets({ apiKey, apiSecret });
    const totalBrl = Number(assets.reduce((s, a) => s + a.balance, 0).toFixed(2));
    return {
      ok: true,
      exchange: "Mercado Bitcoin",
      assetsCount: assets.length,
      totalBrl,
      assetsPreview: assets.slice(0, 8),
      notices,
    };
  } catch (err) {
    return { ok: false, exchange: "Mercado Bitcoin", error: err.message };
  }
}

// ===== Sincronização isolada por usuário =====
async function syncCryptoForUser(db, cryptoConfig) {
  const cfg = cryptoConfig && typeof cryptoConfig === "object" ? cryptoConfig : {};
  const exchanges = [
    {
      key: "binance",
      itemId: "crypto:binance",
      institution: "Binance",
      creds: cfg.binance,
      fetcher: fetchBinanceAssets,
    },
    {
      key: "mercadoBitcoin",
      itemId: "crypto:mercadobitcoin",
      institution: "Mercado Bitcoin",
      creds: cfg.mercadoBitcoin,
      fetcher: fetchMercadoBitcoinAssets,
    },
  ];

  const upInv = db.prepare(
    "INSERT OR REPLACE INTO investments (id, name, type, subtype, code, balance, item_id, institution, quantity, unit_value, amount_original, inv_date, inv_status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
  );
  const delInvByItem = db.prepare("DELETE FROM investments WHERE item_id = ?");
  const chkQualquerOpAtivo = db.prepare("SELECT 1 FROM inv_operacoes WHERE UPPER(ativo) = UPPER(?) LIMIT 1");
  const insOp = db.prepare(`
    INSERT OR IGNORE INTO inv_operacoes
      (ativo, ticker_original, classe, tipo, cotas, preco_unitario, taxa_corretagem, valor_bruto, mes_ano, ordem_cronologica, observacoes, pluggy_tx_id, origem)
    VALUES (?, ?, 'Criptoativos', 'compra', ?, ?, 0, ?, ?, ?, ?, ?, 'pluggy')
  `);

  let ignoradasOp = new Set();
  try {
    ignoradasOp = new Set(db.prepare("SELECT pluggy_tx_id FROM inv_operacoes_ignoradas").all().map((r) => r.pluggy_tx_id));
  } catch { /* noop */ }
  let nextOrd = 0;
  try {
    nextOrd = Number(db.prepare("SELECT COALESCE(MAX(ordem_cronologica), 0) AS m FROM inv_operacoes").get().m) || 0;
  } catch { /* noop */ }

  let investmentsCount = 0;
  let removedCount = 0;
  const notices = [];
  const summary = [];
  const todayIso = new Date().toISOString();
  const mesAtual = todayIso.slice(0, 7);

  for (const ex of exchanges) {
    const enabled = Boolean(ex.creds?.apiKey && ex.creds?.apiSecret);
    if (!enabled) {
      const res = delInvByItem.run(ex.itemId);
      removedCount += Number(res.changes) || 0;
      continue;
    }

    try {
      const { assets, notices: exNotices } = await ex.fetcher(ex.creds);
      if (Array.isArray(exNotices) && exNotices.length) {
        notices.push(...exNotices);
      }

      db.exec("BEGIN");
      try {
        delInvByItem.run(ex.itemId);
        for (const a of assets) {
          const id = `${ex.itemId}:${a.code}`;
          const subtype = a.code === "BRL" ? "FIAT" : "CRYPTO";
          const displayName = `${a.code} (${ex.institution})`;
          upInv.run(
            id,
            displayName,
            "CRYPTO",
            subtype,
            a.code,
            a.balance,
            ex.itemId,
            ex.institution,
            a.quantity,
            a.unitValue,
            a.balance,
            todayIso,
            "ACTIVE"
          );
          investmentsCount++;

          if (a.code !== "BRL") {
            const posId = `cryptopos:${ex.key}:${a.code}`;
            if (!ignoradasOp.has(posId) && !chkQualquerOpAtivo.get(a.code)) {
              nextOrd++;
              insOp.run(
                a.code,
                a.code,
                a.quantity,
                a.unitValue,
                a.balance,
                mesAtual,
                nextOrd,
                `Posição sincronizada (${ex.institution})`,
                posId
              );
            }
          }
        }
        db.exec("COMMIT");
      } catch (dbErr) {
        try { db.exec("ROLLBACK"); } catch (_) {}
        throw dbErr;
      }

      summary.push({
        institution: ex.institution,
        status: "UPDATED",
        accountsCount: 1,
        investmentsCount: assets.length,
        products: ["CRYPTO"],
        notices: exNotices || [],
      });
    } catch (err) {
      notices.push(`${ex.institution}: ${err.message}`);
      summary.push({
        institution: ex.institution,
        status: "ERROR",
        accountsCount: 0,
        investmentsCount: 0,
        products: ["CRYPTO"],
        notices: [err.message],
      });
    }
  }

  return { investmentsCount, removedCount, notices, summary };
}

module.exports = {
  hasCryptoConfigured,
  converterParaBrl,
  fetchBinancePublicPrices,
  fetchBinanceAssets,
  testBinanceConnection,
  fetchMercadoBitcoinAssets,
  testMercadoBitcoinConnection,
  syncCryptoForUser,
};
