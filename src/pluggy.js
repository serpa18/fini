// ============================================================
// src/pluggy.js
// Cliente Pluggy por usuário (sem estado global compartilhado)
// ============================================================

const PLUGGY_API = "https://api.pluggy.ai";

function normalizePluggyItems(config = {}) {
  if (Array.isArray(config.items) && config.items.length > 0) {
    return config.items
      .map((it) => ({
        itemId: String(it.itemId || it.id || "").trim(),
        name: String(it.name || "").trim(),
      }))
      .filter((it) => it.itemId);
  }

  const rawIds = Array.isArray(config.itemIds)
    ? config.itemIds
    : String(config.itemIds || "").split(",");
  const rawNames = Array.isArray(config.itemNames)
    ? config.itemNames
    : String(config.itemNames || "").split(",");

  return rawIds
    .map((id, idx) => ({
      itemId: String(id || "").trim(),
      name: String(rawNames[idx] || "").trim(),
    }))
    .filter((it) => it.itemId);
}

function createPluggyClient(config = {}) {
  const clientId = String(config.clientId || "").trim();
  const clientSecret = String(config.clientSecret || "").trim();
  const items = normalizePluggyItems(config);

  let cachedToken = null;
  let tokenExpiresAt = 0;

  function getItems() {
    return items.slice();
  }

  function getItemIds() {
    return items.map((i) => i.itemId);
  }

  async function getToken() {
    if (!clientId || !clientSecret) {
      throw new Error("Client ID e Client Secret da Pluggy são obrigatórios.");
    }
    if (cachedToken && Date.now() < tokenExpiresAt - 60000) return cachedToken;

    const res = await fetch(`${PLUGGY_API}/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId, clientSecret }),
      signal: AbortSignal.timeout(20000),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.apiKey) {
      throw new Error(
        `Falha na autenticação do Pluggy (HTTP ${res.status}): ${data.message || "verifique Client ID e Client Secret."}`
      );
    }

    cachedToken = data.apiKey;
    tokenExpiresAt = Date.now() + (data.expiresIn || 7200) * 1000;
    return cachedToken;
  }

  async function api(apiPath) {
    const token = await getToken();
    const res = await fetch(`${PLUGGY_API}${apiPath}`, {
      headers: { "x-api-key": token },
      signal: AbortSignal.timeout(25000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Erro na API do Pluggy (HTTP ${res.status}) em ${apiPath}: ${data.message || JSON.stringify(data)}`);
    }
    return data;
  }

  async function getItemDetails(itemId) {
    return api(`/items/${encodeURIComponent(itemId)}`);
  }

  async function getAccountsByItem(itemId) {
    const data = await api(`/accounts?itemId=${encodeURIComponent(itemId)}`);
    return data.results || [];
  }

  async function getTransactions(accountId, { dateFrom, dateTo } = {}) {
    const all = [];
    let next = null;

    const params = new URLSearchParams();
    params.set("accountId", accountId);
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);

    do {
      const reqPath = next
        ? `/v2/transactions${next}`
        : `/v2/transactions?${params.toString()}`;
      const data = await api(reqPath);
      all.push(...(data.results || []));
      next = data.next || null;
    } while (next);

    return all;
  }

  async function getCreditCards(itemId) {
    const data = await api(`/credit-cards?itemId=${encodeURIComponent(itemId)}`);
    return data.results || [];
  }

  async function getInvestments(itemId) {
    // Tenta primeiro /v2/investments com paginação por cursor
    try {
      const all = [];
      let next = null;
      let pages = 0;
      do {
        const reqPath = next
          ? `/v2/investments${next.startsWith("?") ? next : "?" + next}`
          : `/v2/investments?itemId=${encodeURIComponent(itemId)}`;
        const data = await api(reqPath);
        all.push(...(data.results || []));
        next = data.next || null;
        pages++;
      } while (next && pages < 20);
      return all;
    } catch (err) {
      const msg = String(err.message || "");
      // Fallback para /investments legado com paginação por página
      if (!msg.includes("HTTP 404") && !msg.includes("HTTP 400") && !msg.includes("HTTP 405")) {
        throw err;
      }
    }

    const all = [];
    let page = 1;
    let totalPages = 1;
    do {
      const data = await api(`/investments?itemId=${encodeURIComponent(itemId)}&page=${page}&pageSize=500`);
      all.push(...(data.results || []));
      totalPages = Number(data.totalPages) || 1;
      page++;
    } while (page <= totalPages && page <= 20);
    return all;
  }

  async function getInvestmentTransactions(investmentId) {
    const all = [];
    let page = 1;
    let totalPages = 1;
    try {
      do {
        const data = await api(`/investments/${encodeURIComponent(investmentId)}/transactions?page=${page}&pageSize=100`);
        all.push(...(data.results || []));
        totalPages = Number(data.totalPages) || 1;
        page++;
      } while (page <= totalPages && page <= 5);
      return all;
    } catch (err) {
      const msg = String(err.message || "");
      if (msg.includes("HTTP 400") || msg.includes("HTTP 403") || msg.includes("HTTP 404")) {
        return [];
      }
      throw err;
    }
  }

  async function getBills(accountId) {
    try {
      const all = [];
      let page = 1;
      let totalPages = 1;
      do {
        const data = await api(`/bills?accountId=${encodeURIComponent(accountId)}&pageSize=100&page=${page}`);
        const rows = Array.isArray(data?.results) ? data.results : [];
        if (!rows.length) break;
        all.push(...rows);
        totalPages = Number(data?.totalPages) || 1;
        page++;
      } while (page <= totalPages && page <= 5);
      if (all.length) return all;
    } catch {
      // tenta o endpoint legado (cartão)
    }
    const legacy = await api(`/credit-cards/${encodeURIComponent(accountId)}/bills`);
    return legacy.results || legacy.bills || [];
  }

  return {
    getItems,
    getItemIds,
    getToken,
    getItemDetails,
    getAccountsByItem,
    getTransactions,
    getCreditCards,
    getInvestments,
    getInvestmentTransactions,
    getBills,
  };
}

async function testPluggyConnection(config = {}) {
  const client = createPluggyClient(config);
  const items = client.getItems();

  try {
    await client.getToken();
  } catch (err) {
    return {
      ok: false,
      authOk: false,
      error: err.message,
      items: [],
    };
  }

  if (items.length === 0) {
    return {
      ok: false,
      authOk: true,
      error: "Credenciais válidas, mas informe ao menos um Item ID para testar.",
      items: [],
    };
  }

  const results = [];
  let anyOk = false;
  for (const it of items) {
    try {
      const det = await client.getItemDetails(it.itemId);
      const accounts = await client.getAccountsByItem(it.itemId).catch(() => []);
      anyOk = true;
      results.push({
        itemId: it.itemId,
        name: it.name || det.connector?.name || "Instituição",
        connectorName: det.connector?.name || null,
        status: det.status || "UPDATED",
        accountsCount: Array.isArray(accounts) ? accounts.length : 0,
        ok: true,
        error: null,
      });
    } catch (err) {
      results.push({
        itemId: it.itemId,
        name: it.name || "Instituição",
        connectorName: null,
        status: "ERROR",
        accountsCount: 0,
        ok: false,
        error: err.message,
      });
    }
  }

  return {
    ok: anyOk && results.every((r) => r.ok),
    partialOk: anyOk,
    authOk: true,
    error: anyOk ? null : "Nenhum dos Item IDs pôde ser acessado com estas credenciais.",
    items: results,
  };
}

module.exports = { createPluggyClient, testPluggyConnection, normalizePluggyItems };
