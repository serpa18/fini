const { createPluggyClient } = require("./pluggy");
const { categorize } = require("./categorizer");
const { classificarAtivoB3 } = require("./carteira");

// Categorias do Pluggy (inglês) → categorias do Fini (português)
const CAT_PLUGGY = {
  // Alimentação
  "food and drink": "Alimentação", "food": "Alimentação", "groceries": "Alimentação",
  "restaurants": "Alimentação", "eating out": "Alimentação", "bakery": "Alimentação",
  "bars": "Lazer", "coffee shops": "Alimentação", "fast food": "Alimentação",
  "meal delivery": "Alimentação", "supermarkets": "Alimentação", "convenience stores": "Alimentação",
  "drinks": "Alimentação", "cafe": "Alimentação", "cafeteria": "Alimentação",
  // Compras
  "shopping": "Compras", "online shopping": "Compras", "retail": "Compras",
  "clothing": "Compras", "electronics": "Compras", "department stores": "Compras",
  "home goods": "Compras", "furniture": "Compras", "appliances": "Compras",
  "sports equipment": "Compras", "toys": "Compras", "gifts": "Compras",
  "jewelry": "Compras", "cosmetics": "Compras", "personal care": "Compras",
  "books": "Educação", "stationery": "Educação",
  // Transporte
  "transportation": "Transporte", "transport": "Transporte",
  "public transportation": "Transporte", "vehicle": "Transporte",
  "vehicle maintenance": "Transporte", "fuel": "Transporte", "gasoline": "Transporte",
  "gas": "Transporte", "parking": "Transporte", "toll": "Transporte",
  "taxi": "Transporte", "rideshare": "Transporte", "uber": "Transporte",
  "car rental": "Transporte", "airport and airlines": "Transporte",
  "airlines": "Transporte", "airline": "Transporte", "flights": "Transporte",
  "train": "Transporte", "bus": "Transporte", "ferry": "Transporte",
  // Moradia
  "housing": "Moradia", "home": "Moradia", "rent": "Moradia",
  "utilities": "Moradia", "water": "Moradia", "electricity": "Moradia",
  "energy": "Moradia", "gas bill": "Moradia", "home improvement": "Moradia",
  "repairs": "Moradia", "property": "Moradia", "maintenance": "Moradia",
  "insurance": "Moradia",
  // Assinaturas
  "subscription": "Assinaturas", "subscriptions": "Assinaturas",
  "streaming": "Assinaturas", "digital services": "Assinaturas",
  "software": "Assinaturas", "apps": "Assinaturas",
  "telecommunication": "Assinaturas", "internet": "Assinaturas",
  "phone": "Assinaturas", "cable": "Assinaturas", "tv": "Assinaturas",
  "gym": "Saúde", "membership": "Assinaturas", "club membership": "Assinaturas",
  // Lazer
  "entertainment": "Lazer", "leisure": "Lazer", "travel": "Lazer",
  "vacation": "Lazer", "hotel": "Lazer", "lodging": "Lazer",
  "tourism": "Lazer", "cinema": "Lazer", "games": "Lazer",
  "concerts": "Lazer", "nightlife": "Lazer", "parties": "Lazer",
  // Saúde
  "health": "Saúde", "health & fitness": "Saúde", "fitness": "Saúde",
  "pharmacy": "Saúde", "optometry": "Saúde", "optical": "Saúde",
  "hospital": "Saúde", "doctor": "Saúde", "dental": "Saúde",
  "medicine": "Saúde", "clinic": "Saúde",
  // Educação
  "education": "Educação", "tuition": "Educação", "school": "Educação",
  "university": "Educação", "course": "Educação", "courses": "Educação",
  // Serviços
  "services": "Serviços", "service": "Serviços", "professional services": "Serviços",
  "legal": "Serviços", "tax": "Serviços", "fees": "Serviços",
  "loans": "Serviços", "interest": "Serviços", "bank fees": "Serviços",
  // Entradas / outros
  "income": "Outros", "salary": "Outros", "wages": "Outros",
  "transfer": "Outros", "other": "Outros", "miscellaneous": "Outros",
};

// Normaliza + remove acentos (ex.: "Cartão" vira "cartao")
function norm(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizarPadraoRegra(merchant, description) {
  const m = norm(merchant || "");
  if (m && m.length >= 2) return m;
  let d = norm(description || "");
  d = d
    .replace(/^(compra no debito|compra cartao|pag\*|pg \*|pix enviado|pix recebido|transferencia enviada pelo pix|transferencia recebida pelo pix)\s*[:|-]?\s*/g, "")
    .replace(/\s+\d{2}\/\d{2}(\/\d{2,4})?.*$/, "")
    .trim();
  return d || norm(description || "");
}

function isInternalInvestmentMovement(texto) {
  return (
    texto.includes("aplicacao fundo") ||
    texto.includes("aplicacao rdb") ||
    texto.includes("aplicacao - cdb") ||
    texto.includes("aplicacao cdb") ||
    texto.includes("aplicacao - lci") ||
    texto.includes("aplicacao lci") ||
    texto.includes("aplicacao - lca") ||
    texto.includes("aplicacao lca") ||
    texto.includes("aplicacao tesouro") ||
    texto.includes("aplicacao - tesouro") ||
    texto.includes("resgate fundo") ||
    texto.includes("resgate rdb") ||
    texto.includes("resgate - cdb") ||
    texto.includes("resgate cdb") ||
    texto.includes("resgate - lci") ||
    texto.includes("resgate lci") ||
    texto.includes("resgate - lca") ||
    texto.includes("resgate lca") ||
    texto.includes("resgate tesouro") ||
    texto.includes("resgate - tesouro") ||
    texto.includes("debito b3") ||
    texto.includes("nota bov") ||
    texto.includes("transferencia recebida da conta investimento") ||
    texto.includes("transferencia enviada para a conta digital") ||
    texto.includes("entre contas") ||
    texto.includes("mesma titularidade")
  );
}

// Detecta pagamento de fatura / movimentação interna entre contas/aplicações:
// o gasto já é contado item a item nas compras; o pagamento do total NÃO deve somar de novo.
function isFaturaPayment(t, account = null) {
  const texto = norm((t.merchant?.name || "") + " " + (t.description || ""));
  if (texto.includes("fatura")) return true;
  const pagou = texto.includes("pagamento") || texto.includes("pgto") || texto.includes("pagto") || texto.includes("pago ");
  const cartao = texto.includes("cartao");
  if (pagou && cartao) return true;

  const isCreditAcc = Boolean(
    account &&
      ((account.type || "").toUpperCase().includes("CREDIT") ||
        (account.subtype || "").toUpperCase() === "CREDIT_CARD")
  );
  if (
    isCreditAcc &&
    (texto === "pagamento recebido" ||
      texto.startsWith("pagamento efetuado") ||
      texto.includes("pagamento de fatura"))
  ) {
    return true;
  }

  if (isInternalInvestmentMovement(texto)) return true;

  return false;
}

function resolveCategoryWithMeta(t, account = null, rulesCtx = null) {
  // 0a) Override manual salvo pelo usuário para este ID
  if (rulesCtx?.overrides && rulesCtx.overrides.has(t.id)) {
    return { category: rulesCtx.overrides.get(t.id), manual: 1 };
  }

  // 0b) Regra aprendida pelo usuário ("Aplicar sempre")
  const merchantName = t.merchant?.name || (typeof t.merchant === "string" ? t.merchant : "");
  const padrao = normalizarPadraoRegra(merchantName, t.description);
  const texto = norm(merchantName + " " + (t.description || ""));
  if (rulesCtx?.rules && rulesCtx.rules.length) {
    for (const r of rulesCtx.rules) {
      if (padrao === r.pattern || (r.pattern.length >= 3 && texto.includes(r.pattern))) {
        return { category: r.category, manual: 0 };
      }
    }
  }

  // 0c) Pagamento de fatura / transferência entre contas → não é despesa/receita
  if (isFaturaPayment(t, account)) return { category: "Transferências", manual: 0 };
  // 1) Categoria enviada pelo Pluggy
  if (t.category && typeof t.category === "string") {
    const cat = norm(t.category);
    if (CAT_PLUGGY[cat]) return { category: CAT_PLUGGY[cat], manual: 0 };
    // Match parcial: cobre subcategorias como "Food and drink - Groceries"
    for (const chave of Object.keys(CAT_PLUGGY)) {
      if (chave.length >= 3 && (cat.includes(chave) || chave.includes(cat))) {
        return { category: CAT_PLUGGY[chave], manual: 0 };
      }
    }
  }
  // 2) Fallback por palavras-chave na descrição (cobre categorias vazias)
  const KW = [
    ["Alimentação", ["mercado", "supermercado", "padaria", "acougue", "hortifruti", "restaurante", "lanchonete", "pizza", "ifood", "uber eats", "rappi", "mc donald", "subway", "habib", "barbecue", "grill"]],
    ["Compras", ["amazon", "mercado livre", "magalu", "magazine luiza", "casas bahia", "shein", "shopee", "americanas", "roupa", "calcado", "eletronico"]],
    ["Transporte", ["posto", "combustivel", "gasolina", "uber", "99taxi", "99 taxi", "estacionamento", "pedagio", "peagio"]],
    ["Assinaturas", ["netflix", "spotify", "youtube", "prime video", "disney", "hbo", "max", "apple tv", "google play", "microsoft", "adobe", "assinatura", "mensalidade", "internet", "vivo", "claro", "tim", "oi fibra"]],
    ["Saúde", ["farmacia", "drogasil", "droga raia", "drogaria", "pague menos", "consultorio", "clinica", "dentista", "hospital", "laboratorio", "exame"]],
    ["Lazer", ["cinema", "cinemark", "ingresso", "show", "bar", "pub", "viagem", "hotel", "passagem", "aereo", "azul", "latam", "gol linhas"]],
    ["Moradia", ["condominio", "aluguel", "agua", "luz", "energia", "celesc", "copel", "enel", "sabesp", "gas", "petrobras"]],
    ["Educação", ["escola", "faculdade", "curso", "colegio", "matricula", "kumon", "wizard", "ccaa"]],
    ["Serviços", ["seguro", "cartorio", "advogado", "contador", "imposto", "boleto banco", "taxa", "tarifa", "anuidade"]],
  ];
  for (const [cat, palavras] of KW) {
    for (const p of palavras) {
      if (texto.includes(p)) return { category: cat, manual: 0 };
    }
  }
  // 3) Último recurso: categorizador antigo
  return { category: categorize(t.description || "") || "Outros", manual: 0 };
}

function resolveCategory(t, account = null, rulesCtx = null) {
  return resolveCategoryWithMeta(t, account, rulesCtx).category;
}

function carregarContextoRegras(db) {
  const overrides = new Map();
  try {
    const manualRows = db.prepare("SELECT id, category FROM transactions WHERE COALESCE(manual_category, 0) = 1").all();
    for (const r of manualRows) overrides.set(r.id, r.category);
    const overRows = db.prepare("SELECT tx_id, category FROM tx_manual_overrides").all();
    for (const r of overRows) overrides.set(r.tx_id, r.category);
  } catch { /* tabelas ainda em boot */ }

  let rules = [];
  try {
    rules = db.prepare("SELECT pattern, category FROM tx_category_rules").all()
      .sort((a, b) => b.pattern.length - a.pattern.length);
  } catch { /* ignorar */ }

  return { overrides, rules };
}

// Corrige lançamentos já salvos em versões anteriores (ex.: Pagamento recebido no cartão como 'Outros')
function aplicarCorrecaoHistoricaCategorias(db) {
  try {
    const ja = db.prepare("SELECT value FROM meta WHERE key = 'fix_transfer_cats_v3'").get();
    if (ja) return 0;

    const rows = db.prepare(`
      SELECT t.id, t.description, t.merchant, t.category, t.manual_category, a.type AS acc_type, a.subtype AS acc_subtype
      FROM transactions t
      LEFT JOIN accounts a ON a.id = t.account_id
      WHERE COALESCE(t.manual_category, 0) = 0
    `).all();

    const upd = db.prepare("UPDATE transactions SET category = 'Transferências' WHERE id = ?");
    let corrigidos = 0;
    db.exec("BEGIN");
    try {
      for (const r of rows) {
        if (r.category === "Transferências") continue;
        const fakeTx = { id: r.id, description: r.description, merchant: { name: r.merchant } };
        const fakeAcc = { type: r.acc_type, subtype: r.acc_subtype };
        if (isFaturaPayment(fakeTx, fakeAcc)) {
          upd.run(r.id);
          corrigidos++;
        }
      }
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fix_transfer_cats_v3', ?)").run(new Date().toISOString());
      db.exec("COMMIT");
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch (_) {}
      throw err;
    }
    if (corrigidos > 0) console.log(`Migração de categorias: ${corrigidos} transações internas marcadas como Transferências`);
    return corrigidos;
  } catch (e) {
    console.error("Aviso na migração de categorias:", e.message);
    return 0;
  }
}

// Remove contas, transações, faturas, investimentos, proventos e metas órfãos de itens Pluggy removidos/reconectados.
function limparItensRemovidos(db, activeItemIds) {
  if (!Array.isArray(activeItemIds) || activeItemIds.length === 0) {
    return { accountsRemoved: 0, txRemoved: 0, billsRemoved: 0, invRemoved: 0, provRemoved: 0, metaRemoved: 0 };
  }
  const activeSet = new Set(activeItemIds.filter(Boolean));
  const placeholders = [...activeSet].map(() => "?").join(",");

  let accountsRemoved = 0;
  let txRemoved = 0;
  let billsRemoved = 0;
  let invRemoved = 0;
  let provRemoved = 0;
  let metaRemoved = 0;

  db.exec("BEGIN");
  try {
    const orphanAccounts = db.prepare(
      `SELECT id FROM accounts WHERE item_id IS NOT NULL AND item_id NOT IN (${placeholders})`
    ).all(...activeSet);
    const orphanAccountIds = orphanAccounts.map((r) => r.id);

    if (orphanAccountIds.length > 0) {
      const accPlaceholders = orphanAccountIds.map(() => "?").join(",");

      // Preserva categorias manuais migrando para a transação equivalente na conta ativa
      const manualOrphans = db.prepare(
        `SELECT id, date, amount, description, category
         FROM transactions
         WHERE account_id IN (${accPlaceholders}) AND COALESCE(manual_category, 0) = 1`
      ).all(...orphanAccountIds);

      if (manualOrphans.length > 0) {
        const findActiveMatch = db.prepare(
          `SELECT id FROM transactions
           WHERE account_id NOT IN (${accPlaceholders})
             AND date = ? AND amount = ? AND description = ?
             AND COALESCE(manual_category, 0) = 0
           LIMIT 1`
        );
        const updActiveCat = db.prepare(
          "UPDATE transactions SET category = ?, manual_category = 1 WHERE id = ?"
        );
        const upsertOverride = db.prepare(
          "INSERT OR REPLACE INTO tx_manual_overrides (tx_id, category, updated_at) VALUES (?, ?, datetime('now'))"
        );
        for (const mo of manualOrphans) {
          const match = findActiveMatch.get(...orphanAccountIds, mo.date, mo.amount, mo.description);
          if (match) {
            updActiveCat.run(mo.category, match.id);
            try { upsertOverride.run(match.id, mo.category); } catch (_) {}
          }
        }
      }

      const delProv = db.prepare(
        `DELETE FROM inv_proventos
         WHERE origem = 'pluggy'
           AND tx_id IN (SELECT id FROM transactions WHERE account_id IN (${accPlaceholders}))`
      ).run(...orphanAccountIds);
      provRemoved = Number(delProv.changes) || 0;

      const delTx = db.prepare(
        `DELETE FROM transactions WHERE account_id IN (${accPlaceholders})`
      ).run(...orphanAccountIds);
      txRemoved = Number(delTx.changes) || 0;

      const delBills = db.prepare(
        `DELETE FROM bills WHERE card_id IN (${accPlaceholders})`
      ).run(...orphanAccountIds);
      billsRemoved = Number(delBills.changes) || 0;

      const delAcc = db.prepare(
        `DELETE FROM accounts WHERE id IN (${accPlaceholders})`
      ).run(...orphanAccountIds);
      accountsRemoved = Number(delAcc.changes) || 0;
    }

    const delInv = db.prepare(
      `DELETE FROM investments WHERE item_id IS NOT NULL AND item_id NOT LIKE 'crypto:%' AND item_id NOT IN (${placeholders})`
    ).run(...activeSet);
    invRemoved = Number(delInv.changes) || 0;

    const metaRows = db.prepare(
      "SELECT key FROM meta WHERE key LIKE 'consent_%' OR key LIKE 'last_update_%' OR key LIKE 'status_%'"
    ).all();
    const delMeta = db.prepare("DELETE FROM meta WHERE key = ?");
    for (const r of metaRows) {
      let suffix = null;
      if (r.key.startsWith("consent_")) suffix = r.key.slice("consent_".length);
      else if (r.key.startsWith("last_update_")) suffix = r.key.slice("last_update_".length);
      else if (r.key.startsWith("status_")) suffix = r.key.slice("status_".length);
      if (suffix && !activeSet.has(suffix)) {
        delMeta.run(r.key);
        metaRemoved++;
      }
    }

    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch (_) {}
    throw err;
  }

  if (accountsRemoved || txRemoved || billsRemoved || invRemoved || provRemoved || metaRemoved) {
    console.log(
      `Limpeza de itens removidos: ${accountsRemoved} conta(s), ${txRemoved} transação(ões), ` +
      `${billsRemoved} fatura(s), ${invRemoved} investimento(s), ${provRemoved} provento(s), ${metaRemoved} meta(s)`
    );
  }
  return { accountsRemoved, txRemoved, billsRemoved, invRemoved, provRemoved, metaRemoved };
}

async function syncUser(db, pluggyConfig) {
  if (!pluggyConfig || !pluggyConfig.clientId || !pluggyConfig.clientSecret) {
    return { skipped: true, reason: "Credenciais Pluggy não configuradas." };
  }
  const pluggy = createPluggyClient(pluggyConfig);
  const items = pluggy.getItems();
  if (items.length === 0) {
    return { skipped: true, reason: "Nenhum Item ID configurado." };
  }

  const rulesCtx = carregarContextoRegras(db);
  const upAcc = db.prepare(
    "INSERT OR REPLACE INTO accounts (id, name, type, subtype, balance, status, item_id, institution, owner, holder_type, due_date, close_date, credit_limit, available_credit_limit, minimum_payment) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
  );
  const upTx = db.prepare(
    `INSERT OR REPLACE INTO transactions (id, account_id, date, amount, description, category, merchant, installment_number, total_installments, status, manual_category, bill_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  const upCard = db.prepare("INSERT OR REPLACE INTO credit_cards (id, name, brand, balance) VALUES (?,?,?,?)");
  const upInv = db.prepare(
    "INSERT OR REPLACE INTO investments (id, name, type, subtype, code, balance, item_id, institution, quantity, unit_value, amount_original, inv_date, inv_status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
  );
  const upBill = db.prepare(
    "INSERT OR REPLACE INTO bills (id, card_id, due_date, close_date, total_amount, minimum_payment, status) VALUES (?,?,?,?,?,?,?)"
  );
  const setMeta = db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?,?)");

  let totalAccounts = 0;
  let txCount = 0;
  let investmentsCount = 0;
  const notices = [];
  const summaryItems = [];

  for (const itemEntry of items) {
    const itemId = itemEntry.itemId;
    let produtos = [];
    let institution = itemEntry.name || null;
    let itemStatus = "UNKNOWN";
    let itemInvCount = 0;
    const itemNotices = [];
    try {
      const det = await pluggy.getItemDetails(itemId);
      produtos = det.products || [];
      if (!institution) institution = det.connector?.name || null;
      itemStatus = det.status || "UPDATED";
      if (det.consentExpiresAt) setMeta.run(`consent_${itemId}`, det.consentExpiresAt);
      if (det.lastUpdatedAt) setMeta.run(`last_update_${itemId}`, det.lastUpdatedAt);
      if (det.status) setMeta.run(`status_${itemId}`, det.status);
    } catch (err) {
      const msg = "detalhes da conexão " + itemId + ": " + err.message;
      notices.push(msg);
      itemNotices.push(msg);
    }

    const accounts = await pluggy.getAccountsByItem(itemId);
    totalAccounts += accounts.length;

    for (const a of accounts) {
      upAcc.run(
        a.id,
        a.name,
        a.type,
        a.subtype || null,
        a.balance ?? null,
        a.status || "UPDATED",
        itemId,
        institution,
        a.owner || null,
        a.creditData?.holderType || null,
        a.creditData?.balanceDueDate || null,
        a.creditData?.balanceCloseDate || null,
        a.creditData?.creditLimit ?? null,
        a.creditData?.availableCreditLimit ?? null,
        a.creditData?.minimumPayment ?? null
      );

      if (!produtos.length || produtos.includes("TRANSACTIONS")) {
        try {
          const hoje = new Date();
          const anoAtual = hoje.getFullYear();
          const dateFrom = `${anoAtual - 1}-01-01`;
          const dateTo = `${anoAtual}-${String(hoje.getMonth() + 1).padStart(2, "0")}-${String(hoje.getDate()).padStart(2, "0")}`;

          const txs = await pluggy.getTransactions(a.id, { dateFrom, dateTo });
          db.exec("BEGIN");
          try {
            for (const t of txs) {
              let amount = t.amount ?? 0;
              // Compras de cartão chegam com amount positivo; o campo type indica
              // a direção real (DEBIT = dinheiro saiu). Normaliza o sinal.
              if (t.type === "CREDIT") amount = Math.abs(amount);
              else if (t.type === "DEBIT") amount = -Math.abs(amount);

              const resolved = resolveCategoryWithMeta(t, a, rulesCtx);
              upTx.run(
                t.id,
                a.id,
                t.date,
                amount,
                t.description || "",
                resolved.category,
                t.merchant?.name || null,
                t.installmentNumber ?? t.creditCardMetadata?.installmentNumber ?? null,
                t.totalInstallments ?? t.creditCardMetadata?.totalInstallments ?? null,
                t.status || null,
                resolved.manual,
                t.creditCardMetadata?.billId || null
              );
              txCount++;
            }
            db.exec("COMMIT");
          } catch (txErr) {
            try { db.exec("ROLLBACK"); } catch (_) {}
            throw txErr;
          }
        } catch (err) {
          notices.push("transações da conta " + a.id + ": " + err.message);
        }
      }

      // Faturas de cartão de crédito
      if ((a.type || "").toUpperCase().includes("CREDIT") || (a.subtype || "").toUpperCase() === "CREDIT_CARD") {
        try {
          const bills = await pluggy.getBills(a.id);
          for (const b of bills) {
            upBill.run(
              b.id,
              a.id,
              b.dueDate || null,
              b.closeDate || b.billClosingDate || null,
              b.totalAmount ?? null,
              b.minimumPaymentAmount ?? null,
              b.status || null
            );
          }
        } catch (err) {
          notices.push("faturas da conta " + a.id + ": " + err.message);
        }
      }
    }

    if (!produtos.length || produtos.includes("CREDIT_CARDS")) {
      try {
        const cards = await pluggy.getCreditCards(itemId);
        for (const c of cards) upCard.run(c.id, c.name || "", c.brand || "", c.balance ?? null);
      } catch (err) {
        if (!String(err.message || "").includes("403")) {
          notices.push("cartões: " + err.message);
        }
      }
    }

    // Tenta SEMPRE buscar investimentos (mesmo quando item.products omite INVESTMENTS)
    try {
      const inv = await pluggy.getInvestments(itemId);
      if (Array.isArray(inv) && inv.length > 0) {
        db.prepare("DELETE FROM investments WHERE item_id = ?").run(itemId);
        const insInvProv = db.prepare(`
          INSERT OR IGNORE INTO inv_proventos
            (tx_id, ativo, classe, tipo, valor, cotas_base, valor_por_cota, data_pagamento, mes_ano, origem, descricao)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pluggy', ?)
        `);
        const chkProvSem = db.prepare(
          "SELECT 1 FROM inv_proventos WHERE UPPER(ativo) = UPPER(?) AND data_pagamento = ? AND ABS(valor - ?) < 0.02 LIMIT 1"
        );
        const ignoradosProv = new Set(
          db.prepare("SELECT tx_id FROM inv_proventos_ignorados").all().map((r) => r.tx_id)
        );
        const ignoradasOp = new Set(
          db.prepare("SELECT pluggy_tx_id FROM inv_operacoes_ignoradas").all().map((r) => r.pluggy_tx_id)
        );
        const chkOpPluggy = db.prepare("SELECT 1 FROM inv_operacoes WHERE pluggy_tx_id = ? LIMIT 1");
        const chkOpManual = db.prepare(
          "SELECT 1 FROM inv_operacoes WHERE pluggy_tx_id IS NULL AND UPPER(ativo) = UPPER(?) AND tipo = ? AND mes_ano = ? AND ABS(cotas - ?) < 0.01 LIMIT 1"
        );
        const chkQualquerOpAtivo = db.prepare("SELECT 1 FROM inv_operacoes WHERE UPPER(ativo) = UPPER(?) LIMIT 1");
        const insOp = db.prepare(`
          INSERT OR IGNORE INTO inv_operacoes
            (ativo, ticker_original, classe, tipo, cotas, preco_unitario, taxa_corretagem, valor_bruto, mes_ano, ordem_cronologica, observacoes, pluggy_tx_id, origem)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pluggy')
        `);
        let nextOrd = Number(db.prepare("SELECT COALESCE(MAX(ordem_cronologica), 0) AS m FROM inv_operacoes").get().m) || 0;

        const ativosParaTx = [];
        const ativosComSaldo = [];

        for (const i of inv) {
          const invStatus = String(i.status || "").toUpperCase();
          const isResgatado = invStatus === "TOTAL_WITHDRAWAL";
          const bal = isResgatado
            ? 0
            : (Number.isFinite(Number(i.balance)) && Number(i.balance) > 0 ? Number(i.balance) : null) ??
              (Number.isFinite(Number(i.amount)) && Number(i.amount) > 0 ? Number(i.amount) : null) ??
              (Number.isFinite(Number(i.amountOriginal)) && Number(i.amountOriginal) > 0 ? Number(i.amountOriginal) : null) ??
              (Number(i.quantity) > 0 && Number(i.value) > 0 ? Number((Number(i.quantity) * Number(i.value)).toFixed(2)) : 0);
          const code = i.code || i.isin || i.number || "";
          const qty = Number.isFinite(Number(i.quantity)) && Number(i.quantity) > 0 ? Number(i.quantity) : null;
          const unitVal = Number.isFinite(Number(i.value)) && Number(i.value) > 0 ? Number(i.value) : null;
          const amtOrig = Number.isFinite(Number(i.amountOriginal)) && Number(i.amountOriginal) > 0 ? Number(i.amountOriginal) : null;
          const invDate = i.date || i.issueDate || null;

          upInv.run(i.id, i.name || "", i.type || "", i.subtype || "", code, bal, itemId, institution, qty, unitVal, amtOrig, invDate, i.status || null);
          investmentsCount++;
          itemInvCount++;
          if (bal > 0 && !isResgatado) {
            ativosComSaldo.push({ ...i, _bal: bal, _code: code, _qty: qty, _amtOrig: amtOrig, _invDate: invDate });
          }
          ativosParaTx.push(i);
        }

        // Auto-importa proventos e compras/vendas reais de /investments/{id}/transactions (até 60 ativos)
        for (const invItem of ativosParaTx.slice(0, 60)) {
          try {
            const invTxs = await pluggy.getInvestmentTransactions(invItem.id);
            if (!Array.isArray(invTxs) || !invTxs.length) continue;
            const rawTicker = invItem.code || invItem.name || "ATIVO";
            const infoAtivo = classificarAtivoB3(rawTicker);

            for (const t of invTxs) {
              if (!t || !t.id) continue;
              const tType = String(t.type || "").toUpperCase();
              const movType = String(t.movementType || "").toUpperCase();
              const desc = String(t.description || "").trim();
              const descUpper = desc.toUpperCase();
              const amt = Math.abs(Number(t.amount || t.netAmount || 0));
              if (amt <= 0) continue;

              // 1) Compra / Venda -> inv_operacoes (com anti-duplicidade com histórico manual/planilha)
              if (tType === "BUY" || tType === "SELL") {
                const pluggyOpId = `invop:${t.id}`;
                if (ignoradasOp.has(pluggyOpId)) continue;
                if (chkOpPluggy.get(pluggyOpId)) continue;

                const tipoOp = tType === "SELL" ? "venda" : "compra";
                const cotas = Math.abs(Number(t.quantity) || 0) || 1;
                const valorBruto = amt > 0 ? amt : Number((cotas * Math.abs(Number(t.value) || 0)).toFixed(2));
                if (valorBruto <= 0) continue;
                const precoUnit = Number(t.value) > 0 ? Number(t.value) : Number((valorBruto / cotas).toFixed(6));
                const mesAno = String(t.tradeDate || t.date || "").slice(0, 7) || new Date().toISOString().slice(0, 7);

                if (chkOpManual.get(infoAtivo.ativo, tipoOp, mesAno, cotas)) continue;

                const exp = t.expenses || {};
                const taxaReal = Number((
                  (Number(exp.brokerageFee) || 0) +
                  (Number(exp.settlementFee) || 0) +
                  (Number(exp.stockExchangeFee) || 0) +
                  (Number(exp.tradingAssetsNoticeFee) || 0) +
                  (Number(exp.clearingFee) || 0)
                ).toFixed(2));

                nextOrd++;
                insOp.run(
                  infoAtivo.ativo,
                  infoAtivo.tickerOriginal,
                  infoAtivo.classe,
                  tipoOp,
                  cotas,
                  precoUnit,
                  Math.max(0, taxaReal),
                  valorBruto,
                  mesAno,
                  nextOrd,
                  `Importado via ${institution || "Pluggy"}`,
                  pluggyOpId
                );
                continue;
              }

              // 2) Proventos -> inv_proventos
              const txId = `invtx:${t.id}`;
              if (ignoradosProv.has(txId)) continue;

              const isProvType = ["INTEREST", "DIVIDEND", "PROFIT", "AMORTIZATION"].includes(tType);
              const isProvDesc = movType === "CREDIT" && (
                descUpper.includes("DIVIDEND") ||
                descUpper.includes("RENDIMENT") ||
                descUpper.includes("JUROS S") ||
                descUpper.includes("JCP") ||
                descUpper.includes("JSCP") ||
                descUpper.includes("PROVENT") ||
                descUpper.includes("AMORTIZA")
              );
              if (!isProvType && !isProvDesc) continue;

              let tipoProv = "Rendimento";
              if (tType === "DIVIDEND" || descUpper.includes("DIVIDEND")) tipoProv = "Dividendo";
              else if (tType === "AMORTIZATION" || descUpper.includes("AMORTIZA")) tipoProv = "Amortização";
              else if (descUpper.includes("JCP") || descUpper.includes("JSCP") || descUpper.includes("JUROS S")) tipoProv = "JCP";
              else if (tType === "INTEREST" && infoAtivo.classe === "Tesouro") tipoProv = "Cupom Tesouro";

              const dataPag = String(t.date || t.tradeDate || "").slice(0, 10) || new Date().toISOString().slice(0, 10);
              const mesAno = dataPag.slice(0, 7);
              const cotasBase = Number(t.quantity) > 0 ? Number(t.quantity) : null;
              const vpc = cotasBase ? Number((amt / cotasBase).toFixed(6)) : null;

              if (chkProvSem.get(infoAtivo.ativo, dataPag, amt)) continue;

              insInvProv.run(
                txId,
                infoAtivo.ativo,
                infoAtivo.classe,
                tipoProv,
                amt,
                cotasBase,
                vpc,
                dataPag,
                mesAno,
                desc || `${tipoProv} ${infoAtivo.ativo}`
              );
            }
          } catch {
            // mantém sync resiliente se a instituição não expor movimentações do ativo
          }
        }

        // Fallback: cria posição inicial para ativos com saldo positivo sem nenhuma operação registrada
        for (const invItem of ativosComSaldo) {
          const rawTicker = invItem._code || invItem.name || "ATIVO";
          const infoAtivo = classificarAtivoB3(rawTicker);
          const posId = `invpos:${invItem.id}`;
          if (ignoradasOp.has(posId)) continue;
          if (chkQualquerOpAtivo.get(infoAtivo.ativo)) continue;

          const cotas = invItem._qty || 1;
          const valorBruto = invItem._amtOrig || invItem._bal;
          const precoUnit = Number((valorBruto / cotas).toFixed(6));
          const mesAno = String(invItem._invDate || new Date().toISOString()).slice(0, 7);

          nextOrd++;
          insOp.run(
            infoAtivo.ativo,
            infoAtivo.tickerOriginal,
            infoAtivo.classe,
            "compra",
            cotas,
            precoUnit,
            0,
            valorBruto,
            mesAno,
            nextOrd,
            `Posição sincronizada (${institution || "Pluggy"})`,
            posId
          );
        }
      }
    } catch (err) {
      const msg = String(err.message || "");
      if (!msg.includes("HTTP 403") && !msg.includes("HTTP 404")) {
        notices.push("investimentos: " + msg);
        itemNotices.push("investimentos: " + msg);
      } else {
        itemNotices.push("instituição não expôs investimentos (" + (msg.includes("403") ? "403" : "404") + ")");
      }
    }

    summaryItems.push({
      institution: institution || "Instituição",
      status: itemStatus,
      accountsCount: accounts.length,
      investmentsCount: itemInvCount,
      products: produtos,
      notices: itemNotices,
    });
  }

  limparItensRemovidos(db, items.map((x) => x.itemId).filter(Boolean));

  const syncedAt = new Date().toISOString();
  setMeta.run("last_sync_at", syncedAt);
  setMeta.run("last_sync_summary", JSON.stringify({ syncedAt, items: summaryItems }));

  console.log(`Sincronizado: ${totalAccounts} contas, ${txCount} transações, ${investmentsCount} investimentos`);
  for (const n of notices) console.log("Observação:", n);
  return { skipped: false, totalAccounts, txCount, investmentsCount, notices, summary: summaryItems };
}

module.exports = {
  syncUser,
  limparItensRemovidos,
  norm,
  normalizarPadraoRegra,
  isFaturaPayment,
  resolveCategory,
  resolveCategoryWithMeta,
  carregarContextoRegras,
  aplicarCorrecaoHistoricaCategorias,
};