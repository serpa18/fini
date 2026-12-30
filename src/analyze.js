// ============================================================
// src/analyze.js
// Consultas analíticas sobre o banco SQLite isolado do usuário
// ============================================================

function monthly(db, ano) {
  let rows;
  if (ano) {
    rows = db.prepare(
      `SELECT strftime('%Y-%m', date) AS mes,
              SUM(CASE WHEN amount > 0 AND category <> 'Transferências' THEN amount ELSE 0 END) AS ganhos,
              SUM(CASE WHEN amount < 0 AND category <> 'Transferências' THEN -amount ELSE 0 END) AS gastos
       FROM transactions
       WHERE strftime('%Y', date) = ?
       GROUP BY mes ORDER BY mes DESC`
    ).all(String(ano));
  } else {
    rows = db.prepare(
      `SELECT strftime('%Y-%m', date) AS mes,
              SUM(CASE WHEN amount > 0 AND category <> 'Transferências' THEN amount ELSE 0 END) AS ganhos,
              SUM(CASE WHEN amount < 0 AND category <> 'Transferências' THEN -amount ELSE 0 END) AS gastos
       FROM transactions GROUP BY mes ORDER BY mes DESC`
    ).all();
  }
  return rows.map((r) => ({ ...r, saldo: r.ganhos - r.gastos }));
}

function ranking(db, mes) {
  return db.prepare(
    `SELECT category, SUM(-amount) AS total
     FROM transactions
     WHERE amount < 0 AND category <> 'Transferências' AND strftime('%Y-%m', date) = ?
     GROUP BY category ORDER BY total DESC`
  ).all(mes);
}

function assinaturas(db) {
  return db.prepare(
    `SELECT description, COUNT(*) AS vezes, SUM(-amount) AS total
     FROM transactions
     WHERE amount < 0 AND category = 'Assinaturas'
     GROUP BY description HAVING vezes >= 2`
  ).all();
}

function insights(db, mes) {
  const lista = monthly(db);
  const m = mes ? lista.find((r) => r.mes === mes) : lista[0];
  if (!m) return [];
  const rank = ranking(db, m.mes);
  const top = rank[0];
  const taxaPoupanca = m.ganhos > 0 ? Math.round((m.saldo / m.ganhos) * 100) : 0;
  return {
    mes: m.mes,
    ganhos: m.ganhos,
    gastos: m.gastos,
    saldo: m.saldo,
    taxaPoupanca,
    maiorGasto: top ? { categoria: top.category, total: top.total } : null,
  };
}

function melhores(db) {
  const lista = monthly(db);
  if (!lista.length) {
    return { maiorGanho: null, picoGastos: null, poupancaAno: 0, ano: new Date().getFullYear() };
  }
  const maiorGanho = lista.reduce((a, b) => (b.ganhos > a.ganhos ? b : a));
  const picoGastos = lista.reduce((a, b) => (b.gastos > a.gastos ? b : a));
  const anoAtual = new Date().getFullYear();
  const doAno = lista.filter((m) => m.mes.startsWith(String(anoAtual)));
  const poupancaAno = doAno.reduce((s, m) => s + m.saldo, 0);
  return {
    maiorGanho: { mes: maiorGanho.mes, valor: maiorGanho.ganhos },
    picoGastos: { mes: picoGastos.mes, valor: picoGastos.gastos },
    poupancaAno,
    ano: anoAtual,
  };
}

function saldoPorInstituicao(db) {
  return db.prepare(
    `SELECT COALESCE(institution, name) AS instituicao,
            SUM(balance) AS total,
            COUNT(*) AS contas
     FROM accounts
     WHERE UPPER(COALESCE(type, '')) NOT LIKE '%CREDIT%'
       AND UPPER(COALESCE(subtype, '')) <> 'CREDIT_CARD'
     GROUP BY instituicao
     ORDER BY total DESC`
  ).all();
}

function saldoTotal(db) {
  const row = db.prepare(
    `SELECT SUM(balance) AS total
     FROM accounts
     WHERE UPPER(COALESCE(type, '')) NOT LIKE '%CREDIT%'
       AND UPPER(COALESCE(subtype, '')) <> 'CREDIT_CARD'`
  ).get();
  const tipos = db.prepare(
    `SELECT subtype, COUNT(*) AS n
     FROM accounts
     WHERE UPPER(COALESCE(type, '')) NOT LIKE '%CREDIT%'
       AND UPPER(COALESCE(subtype, '')) <> 'CREDIT_CARD'
     GROUP BY subtype`
  ).all();
  return { total: row.total || 0, contas: tipos, instituicoes: saldoPorInstituicao(db) };
}

function investimentosPorInstituicao(db) {
  return db.prepare(
    `SELECT COALESCE(institution, name) AS instituicao,
            SUM(balance) AS total,
            COUNT(*) AS ativos
     FROM investments
     WHERE COALESCE(balance, 0) > 0
     GROUP BY instituicao
     ORDER BY total DESC`
  ).all();
}

function transacoesRecentes(db, limit = 8) {
  return db.prepare(
    `SELECT id, date, amount, description, category, merchant, COALESCE(manual_category, 0) AS manual_category
     FROM transactions
     ORDER BY date DESC
     LIMIT ?`
  ).all(limit);
}

function investimentos(db) {
  return db.prepare(
    `SELECT id, name, type, subtype, code, balance, institution, quantity, unit_value, amount_original, inv_date
     FROM investments
     WHERE COALESCE(balance, 0) > 0
     ORDER BY balance DESC`
  ).all();
}

function primeiroNomeFormatado(owner) {
  const first = String(owner || "").trim().split(/\s+/)[0] || "";
  if (first.length < 2 || !/[a-zA-ZÀ-ÿ]/.test(first)) return "";
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

function formatarNomesCartoes(cards) {
  const nameMap = new Map();
  const grupos = new Map();
  for (const c of cards || []) {
    const banco = String(c.institution || c.instituicao || c.name || c.nome || "Cartão").trim() || "Cartão";
    const key = banco.toLowerCase();
    if (!grupos.has(key)) grupos.set(key, { banco, list: [] });
    grupos.get(key).list.push(c);
  }

  for (const { banco, list } of grupos.values()) {
    if (list.length === 1) {
      nameMap.set(list[0].id, banco);
      continue;
    }

    const sorted = [...list].sort((a, b) => {
      const rank = (x) => {
        const ht = String(x.holder_type || "").toUpperCase();
        if (ht === "MAIN") return 0;
        if (ht === "ADDITIONAL") return 2;
        return 1;
      };
      return (rank(a) - rank(b)) || ((Number(b.balance) || 0) - (Number(a.balance) || 0));
    });

    const firstNames = sorted.map((c) => primeiroNomeFormatado(c.owner));
    const distinctNames = new Set(firstNames.filter(Boolean));
    const allNamedAndDistinct = firstNames.every(Boolean) && distinctNames.size >= 2;

    if (allNamedAndDistinct) {
      const counts = new Map();
      sorted.forEach((c, i) => {
        const fn = firstNames[i];
        const n = (counts.get(fn) || 0) + 1;
        counts.set(fn, n);
        nameMap.set(c.id, n === 1 ? `${banco} (${fn})` : `${banco} (${fn} ${n})`);
      });
    } else {
      const mainFirst = firstNames[0] || "";
      let addCount = 0;
      const totalAdd = sorted.length - 1;
      sorted.forEach((c, i) => {
        if (i === 0) {
          nameMap.set(c.id, banco);
        } else {
          const fn = firstNames[i];
          if (fn && fn !== mainFirst) {
            nameMap.set(c.id, `${banco} (${fn})`);
          } else {
            addCount++;
            nameMap.set(c.id, totalAdd === 1 ? `${banco} (Adicional)` : `${banco} (Adicional ${addCount + 1})`);
          }
        }
      });
    }
  }
  return nameMap;
}

function carregarContasCartao(db) {
  return db.prepare(
    `SELECT id, name, institution, balance, owner, holder_type,
            due_date, close_date, credit_limit, available_credit_limit, minimum_payment
     FROM accounts
     WHERE UPPER(COALESCE(type, '')) LIKE '%CREDIT%'
        OR UPPER(COALESCE(subtype, '')) = 'CREDIT_CARD'
     ORDER BY COALESCE(institution, name), name`
  ).all();
}

function projetarDataFutura(isoDate, hojeIso) {
  if (!isoDate) return null;
  const base = String(isoDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(base)) return null;
  if (base >= hojeIso) return { date: base, estimada: false };
  const [y0, m0, d0] = base.split("-").map(Number);
  let y = y0;
  let m = m0;
  for (let i = 0; i < 24; i++) {
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    const maxDia = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cand = `${y}-${String(m).padStart(2, "0")}-${String(Math.min(d0, maxDia)).padStart(2, "0")}`;
    if (cand >= hojeIso) return { date: cand, estimada: true };
  }
  return null;
}

function extrairParcela(tx) {
  const nRaw = tx?.installment_number;
  const tRaw = tx?.total_installments;
  const n = nRaw !== null && nRaw !== undefined ? Number(nRaw) : NaN;
  const tot = tRaw !== null && tRaw !== undefined ? Number(tRaw) : NaN;
  if (Number.isInteger(n) && Number.isInteger(tot) && tot >= 2 && tot <= 60 && n >= 1 && n <= tot) {
    return { numero: n, total: tot };
  }

  const desc = String(tx?.description || "");
  if (!desc) return null;

  const mParc = desc.match(/\bparc(?:ela)?\.?\s*(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})(?!\s*\/\s*\d{2,4})\b/i);
  if (mParc) {
    const pn = Number(mParc[1]);
    const pt = Number(mParc[2]);
    if (pt >= 2 && pt <= 48 && pn >= 1 && pn <= pt) {
      return { numero: pn, total: pt };
    }
  }

  const mTrail = desc.match(/(?:\(|\s)(\d{1,2})\s*\/\s*(\d{1,2})\)?\s*$/);
  if (mTrail) {
    const pn = Number(mTrail[1]);
    const pt = Number(mTrail[2]);
    if (pt >= 2 && pt <= 48 && pn >= 1 && pn <= pt) {
      const dt = String(tx?.date || "").slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(dt)) {
        const mm = Number(dt.slice(5, 7));
        const dd = Number(dt.slice(8, 10));
        if (pn === dd && pt === mm) return null;
      }
      return { numero: pn, total: pt };
    }
  }

  return null;
}

function normalizarChaveParcela(tx) {
  const base = String(tx?.merchant || tx?.description || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\bparc(?:ela)?\.?\s*\d{1,2}\s*(?:\/|de)\s*\d{1,2}\b/g, " ")
    .replace(/\b\d{1,2}\s*\/\s*\d{1,2}\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return base.slice(0, 28);
}

function somarMesesIso(ym, delta) {
  const [y0, m0] = String(ym || "").slice(0, 7).split("-").map(Number);
  if (!Number.isInteger(y0) || !Number.isInteger(m0)) return String(ym || "");
  const totalMeses = (y0 * 12) + (m0 - 1) + Number(delta || 0);
  const y = Math.floor(totalMeses / 12);
  const m = (totalMeses % 12) + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
}

function diferencaDiasIso(aIso, bIso) {
  const a = Date.parse(`${String(aIso || "").slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(bIso || "").slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Infinity;
  return Math.round((b - a) / 86400000);
}

function buscarParcelasEmAndamentoDaFatura(db, card, bill, prevBill, hojeIso) {
  if (!bill) return [];
  if (Number(card?.balance || 0) <= 0.01) return [];
  const billRefIso = String(bill.close_date || bill.due_date || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(billRefIso)) return [];
  if (diferencaDiasIso(billRefIso, hojeIso) > 65) return [];

  let rows = [];
  if (bill.id) {
    rows = db.prepare(
      `SELECT id, date, amount, description, merchant,
              COALESCE(NULLIF(TRIM(category), ''), 'Outros') AS category,
              installment_number, total_installments, status
       FROM transactions
       WHERE account_id = ? AND bill_id = ?
         AND amount < 0 AND COALESCE(category, '') <> 'Transferências'
       ORDER BY date(date) DESC, id DESC`
    ).all(card.id, bill.id);
  }

  if (rows.length === 0) {
    const lastClose = String(bill.close_date || bill.due_date).slice(0, 10);
    let prevClose = prevBill?.close_date ? String(prevBill.close_date).slice(0, 10) : null;
    if (!prevClose || prevClose >= lastClose) {
      const [ly, lm, ld] = lastClose.split("-").map(Number);
      const d35 = new Date(Date.UTC(ly, lm - 1, ld));
      d35.setUTCDate(d35.getUTCDate() - 35);
      prevClose = d35.toISOString().slice(0, 10);
    }
    rows = db.prepare(
      `SELECT id, date, amount, description, merchant,
              COALESCE(NULLIF(TRIM(category), ''), 'Outros') AS category,
              installment_number, total_installments, status
       FROM transactions
       WHERE account_id = ?
         AND amount < 0 AND COALESCE(category, '') <> 'Transferências'
         AND UPPER(COALESCE(status, '')) <> 'PENDING'
         AND date(date) >= date(?) AND date(date) <= date(?)
       ORDER BY date(date) DESC, id DESC`
    ).all(card.id, prevClose, lastClose);
  }

  const dedup = new Map();
  for (const r of rows) {
    const parc = extrairParcela(r);
    if (!parc || parc.numero >= parc.total) continue;
    const chave = normalizarChaveParcela(r) || String(r.id);
    const dedupKey = `${chave}|${parc.total}`;
    const prev = dedup.get(dedupKey);
    if (!prev || parc.numero > prev.numero) {
      dedup.set(dedupKey, {
        row: r,
        numero: parc.numero,
        total: parc.total,
        valor: Number(Math.abs(Number(r.amount) || 0).toFixed(2)),
        chave,
      });
    }
  }

  return [...dedup.values()];
}

function calcularCicloAbertoCartao(db, card, hojeIso) {
  const closedBills = db.prepare(
    `SELECT id, close_date, due_date
     FROM bills
     WHERE card_id = ? AND (close_date IS NOT NULL OR due_date IS NOT NULL)
       AND date(COALESCE(close_date, due_date)) <= date(?)
     ORDER BY date(COALESCE(close_date, due_date)) DESC
     LIMIT 2`
  ).all(card.id, hojeIso);
  const lastBill = closedBills[0] || null;
  const prevBill = closedBills[1] || null;

  const lastClose = lastBill?.close_date ? String(lastBill.close_date).slice(0, 10) : null;
  const inicioMes = `${hojeIso.slice(0, 7)}-01`;
  const [hy, hm, hd] = hojeIso.split("-").map(Number);
  const d45 = new Date(Date.UTC(hy, hm - 1, hd));
  d45.setUTCDate(d45.getUTCDate() - 45);
  const janela45d = d45.toISOString().slice(0, 10);
  const cortePending = lastClose || janela45d;

  let rows = db.prepare(
    `SELECT t.id, t.date, t.amount, t.description, t.merchant,
            COALESCE(NULLIF(TRIM(t.category), ''), 'Outros') AS category,
            t.installment_number, t.total_installments, t.status
     FROM transactions t
     WHERE t.account_id = ?
       AND t.amount < 0
       AND COALESCE(t.category, '') <> 'Transferências'
       AND COALESCE(t.bill_id, '') = ''
       AND UPPER(COALESCE(t.status, '')) = 'PENDING'
       AND date(t.date) >= date(?)
     ORDER BY date(t.date) DESC, t.id DESC`
  ).all(card.id, cortePending);

  if (rows.length === 0) {
    const corteFallback = lastClose || inicioMes;
    const opComp = lastClose ? ">" : ">=";
    rows = db.prepare(
      `SELECT t.id, t.date, t.amount, t.description, t.merchant,
              COALESCE(NULLIF(TRIM(t.category), ''), 'Outros') AS category,
              t.installment_number, t.total_installments, t.status
       FROM transactions t
       WHERE t.account_id = ?
         AND t.amount < 0
         AND COALESCE(t.category, '') <> 'Transferências'
         AND COALESCE(t.bill_id, '') = ''
         AND date(t.date) ${opComp} date(?)
       ORDER BY date(t.date) DESC, t.id DESC`
    ).all(card.id, corteFallback);
  }

  const comprasNovas = rows.map((r) => {
    const parc = extrairParcela(r);
    return {
      id: r.id,
      date: r.date,
      amount: Number((Number(r.amount) || 0).toFixed(2)),
      valor: Number(Math.abs(Number(r.amount) || 0).toFixed(2)),
      description: r.description || "",
      merchant: r.merchant || null,
      category: r.category || "Outros",
      installment_number: parc?.numero ?? (r.installment_number ?? null),
      total_installments: parc?.total ?? (r.total_installments ?? null),
      status: r.status || null,
      projetada: false,
      _chave: normalizarChaveParcela(r),
    };
  });

  const projClose = projetarDataFutura(card.close_date || lastBill?.close_date, hojeIso);
  const projDue = projetarDataFutura(card.due_date || lastBill?.due_date, hojeIso);

  const parcelasDaAnterior = buscarParcelasEmAndamentoDaFatura(db, card, lastBill, prevBill, hojeIso);
  const parcelasProjetadas = [];
  for (const item of parcelasDaAnterior) {
    const proxNum = item.numero + 1;
    const jaExiste = comprasNovas.some((t) =>
      t._chave && t._chave === item.chave &&
      (t.installment_number === proxNum || Math.abs(t.valor - item.valor) <= 0.05)
    );
    if (jaExiste) continue;
    parcelasProjetadas.push({
      id: `proj:${card.id}:${item.row.id}:${proxNum}`,
      date: projClose?.date || hojeIso,
      dataCompraOriginal: item.row.date,
      amount: Number((-item.valor).toFixed(2)),
      valor: item.valor,
      description: item.row.description || "",
      merchant: item.row.merchant || null,
      category: item.row.category || "Outros",
      installment_number: proxNum,
      total_installments: item.total,
      status: "PROJECTED",
      projetada: true,
      _chave: item.chave,
    });
  }

  const totalComprasNovas = Number(comprasNovas.reduce((s, r) => s + r.valor, 0).toFixed(2));
  const totalParcelasProjetadas = Number(parcelasProjetadas.reduce((s, r) => s + r.valor, 0).toFixed(2));
  const total = Number((totalComprasNovas + totalParcelasProjetadas).toFixed(2));

  const stripKey = ({ _chave, ...rest }) => rest;
  const comprasNovasLimpas = comprasNovas.map(stripKey);
  const parcelasProjLimpas = parcelasProjetadas.map(stripKey);

  return {
    total,
    qtdCompras: comprasNovas.length + parcelasProjetadas.length,
    totalComprasNovas,
    qtdComprasNovas: comprasNovas.length,
    totalParcelasProjetadas,
    qtdParcelasProjetadas: parcelasProjetadas.length,
    comprasNovas: comprasNovasLimpas,
    parcelasProjetadas: parcelasProjLimpas,
    compras: [...comprasNovasLimpas, ...parcelasProjLimpas].slice(0, 200),
    cicloDesde: lastClose || inicioMes,
    cicloPorFechamento: Boolean(lastClose),
    close_date: projClose?.date || null,
    close_estimada: Boolean(projClose?.estimada),
    due_date: projDue?.date || null,
    due_estimada: Boolean(projDue?.estimada),
    lastBill,
    prevBill,
  };
}

function montarResumoParcelamentos(db, accCards, cardNameMap, ciclosPorCard, todasAbertas, filtroCard, hojeIso) {
  const escopoCards = filtroCard
    ? (accCards || []).filter((c) => c.id === filtroCard)
    : (accCards || []);
  const openBillByCard = new Map();
  for (const f of todasAbertas || []) {
    if (f.origem === "fatura" && !openBillByCard.has(f.card_id)) {
      openBillByCard.set(f.card_id, f);
    }
  }

  const ativosMap = new Map();
  const addAtivo = (card, entry) => {
    const chave = normalizarChaveParcela({ merchant: entry.merchant, description: entry.description }) || String(entry.id);
    const dedupKey = `${card.id}|${chave}|${entry.total}|${Math.round(entry.valor * 100)}`;
    const prev = ativosMap.get(dedupKey);
    if (prev && entry.numero <= prev.parcelaAtual) return;
    const restantes = Math.max(0, entry.total - entry.numero + 1);
    if (restantes <= 0) return;
    const restantesAposAtual = Math.max(0, restantes - 1);
    const mesFim = somarMesesIso(entry.mesInicioAtual, restantesAposAtual);
    ativosMap.set(dedupKey, {
      id: entry.id,
      card_id: card.id,
      cartao: cardNameMap.get(card.id) || card.institution || card.name || "Cartão",
      titulo: entry.merchant || entry.description || "Compra parcelada",
      categoria: entry.category || "Outros",
      valorParcela: Number(entry.valor.toFixed(2)),
      parcelaAtual: entry.numero,
      totalParcelas: entry.total,
      restantes,
      restantesAposAtual,
      totalRestante: Number((entry.valor * restantes).toFixed(2)),
      mesInicioAtual: entry.mesInicioAtual,
      mesFim,
      projetadaNoCiclo: Boolean(entry.projetadaNoCiclo),
    });
  };

  for (const card of escopoCards) {
    const ciclo = ciclosPorCard?.get(card.id);
    const openBill = openBillByCard.get(card.id);

    if (openBill) {
      const mesBill = String(openBill.due_date || hojeIso).slice(0, 7);
      const emFatura = buscarParcelasEmAndamentoDaFatura(db, card, openBill, null, hojeIso);
      for (const item of emFatura) {
        addAtivo(card, {
          id: item.row.id,
          merchant: item.row.merchant,
          description: item.row.description,
          category: item.row.category,
          valor: item.valor,
          numero: item.numero,
          total: item.total,
          mesInicioAtual: mesBill,
          projetadaNoCiclo: false,
        });
      }
      if (ciclo?.comprasNovas?.length) {
        const mesSeguinte = somarMesesIso(mesBill, 1);
        for (const t of ciclo.comprasNovas) {
          if (!t.installment_number || !t.total_installments || t.installment_number >= t.total_installments) continue;
          addAtivo(card, {
            id: t.id,
            merchant: t.merchant,
            description: t.description,
            category: t.category,
            valor: t.valor,
            numero: t.installment_number,
            total: t.total_installments,
            mesInicioAtual: mesSeguinte,
            projetadaNoCiclo: false,
          });
        }
      }
    } else if (ciclo) {
      const mesCiclo = String(ciclo.due_date || hojeIso).slice(0, 7);
      for (const p of ciclo.parcelasProjetadas || []) {
        addAtivo(card, {
          id: p.id,
          merchant: p.merchant,
          description: p.description,
          category: p.category,
          valor: p.valor,
          numero: p.installment_number,
          total: p.total_installments,
          mesInicioAtual: mesCiclo,
          projetadaNoCiclo: true,
        });
      }
      for (const t of ciclo.comprasNovas || []) {
        if (!t.installment_number || !t.total_installments || t.installment_number >= t.total_installments) continue;
        addAtivo(card, {
          id: t.id,
          merchant: t.merchant,
          description: t.description,
          category: t.category,
          valor: t.valor,
          numero: t.installment_number,
          total: t.total_installments,
          mesInicioAtual: mesCiclo,
          projetadaNoCiclo: false,
        });
      }
    }
  }

  const ativos = [...ativosMap.values()].sort(
    (a, b) => (b.totalRestante - a.totalRestante) || (b.valorParcela - a.valorParcela)
  );

  const mesesMap = new Map();
  for (const a of ativos) {
    for (let k = 0; k < a.restantes; k++) {
      const mes = somarMesesIso(a.mesInicioAtual, k);
      let mEntry = mesesMap.get(mes);
      if (!mEntry) {
        mEntry = { mes, total: 0, qtdParcelas: 0, porCartaoMap: new Map(), itens: [] };
        mesesMap.set(mes, mEntry);
      }
      mEntry.total += a.valorParcela;
      mEntry.qtdParcelas += 1;
      const pc = mEntry.porCartaoMap.get(a.card_id) || { card_id: a.card_id, cartao: a.cartao, total: 0, qtd: 0 };
      pc.total += a.valorParcela;
      pc.qtd += 1;
      mEntry.porCartaoMap.set(a.card_id, pc);
      mEntry.itens.push({
        titulo: a.titulo,
        cartao: a.cartao,
        parcela: `${a.parcelaAtual + k}/${a.totalParcelas}`,
        valor: a.valorParcela,
      });
    }
  }

  const projecaoMensal = [...mesesMap.values()]
    .sort((a, b) => a.mes.localeCompare(b.mes))
    .slice(0, 12)
    .map((m) => ({
      mes: m.mes,
      total: Number(m.total.toFixed(2)),
      qtdParcelas: m.qtdParcelas,
      porCartao: [...m.porCartaoMap.values()]
        .map((c) => ({ ...c, total: Number(c.total.toFixed(2)) }))
        .sort((a, b) => b.total - a.total),
      itens: m.itens.sort((a, b) => b.valor - a.valor),
    }));

  const mesAtualRef = projecaoMensal[0]?.mes || hojeIso.slice(0, 7);
  const totalComprometido = Number(ativos.reduce((s, a) => s + a.totalRestante, 0).toFixed(2));
  const totalParcelaMesAtual = projecaoMensal[0]?.total || 0;
  const totalFuturoAposAtual = Number(Math.max(0, totalComprometido - totalParcelaMesAtual).toFixed(2));
  const mesQuitacaoTotal = ativos.length
    ? ativos.reduce((max, a) => (a.mesFim > max ? a.mesFim : max), ativos[0].mesFim)
    : null;
  const maiorMes = projecaoMensal.length
    ? projecaoMensal.reduce((mx, m) => (m.total > mx.total ? m : mx), projecaoMensal[0])
    : null;

  return {
    totalComprometido,
    totalParcelaMesAtual,
    totalFuturoAposAtual,
    mesAtualRef,
    qtdAtivos: ativos.length,
    mesQuitacaoTotal,
    maiorMes: maiorMes ? { mes: maiorMes.mes, total: maiorMes.total, qtdParcelas: maiorMes.qtdParcelas } : null,
    projecaoMensal,
    ativos,
  };
}

function montarFaturasAbertas(db, accCards, nameMap, filtroCard = null, ciclosMap = null, hojeIso = null) {
  const hoje = hojeIso || new Date().toISOString().slice(0, 10);
  const sql = filtroCard
    ? `SELECT b.id, b.card_id, ac.name AS cartao, ac.institution AS instituicao,
              b.due_date, b.close_date, b.total_amount, b.minimum_payment, b.status
       FROM bills b LEFT JOIN accounts ac ON ac.id = b.card_id
       WHERE b.card_id = ?
         AND (UPPER(COALESCE(b.status, '')) = 'OPEN'
              OR (b.due_date IS NOT NULL AND date(b.due_date) >= date('now')))
         AND COALESCE(b.total_amount, 0) > 0
       ORDER BY b.due_date IS NULL, b.due_date ASC`
    : `SELECT b.id, b.card_id, ac.name AS cartao, ac.institution AS instituicao,
              b.due_date, b.close_date, b.total_amount, b.minimum_payment, b.status
       FROM bills b LEFT JOIN accounts ac ON ac.id = b.card_id
       WHERE (UPPER(COALESCE(b.status, '')) = 'OPEN'
              OR (b.due_date IS NOT NULL AND date(b.due_date) >= date('now')))
         AND COALESCE(b.total_amount, 0) > 0
       ORDER BY b.due_date IS NULL, b.due_date ASC`;
  const rows = filtroCard ? db.prepare(sql).all(filtroCard) : db.prepare(sql).all();

  const resultado = rows.map((b) => ({
    id: b.id,
    card_id: b.card_id,
    cartao: nameMap.get(b.card_id) || b.instituicao || b.cartao || "Cartão",
    due_date: b.due_date || null,
    due_estimada: false,
    close_date: b.close_date || null,
    close_estimada: false,
    total_amount: Number((Number(b.total_amount) || 0).toFixed(2)),
    minimum_payment: b.minimum_payment ?? null,
    qtdCompras: null,
    totalComprasNovas: null,
    qtdComprasNovas: null,
    totalParcelasProjetadas: null,
    qtdParcelasProjetadas: null,
    status: b.status || "OPEN",
    origem: "fatura",
  }));

  const cobertos = new Set(resultado.map((f) => f.card_id));
  for (const c of accCards || []) {
    if (filtroCard && c.id !== filtroCard) continue;
    if (cobertos.has(c.id)) continue;
    const ciclo = ciclosMap?.get(c.id) || calcularCicloAbertoCartao(db, c, hoje);
    if (ciclo.total <= 0.01) continue;
    resultado.push({
      id: `open:${c.id}`,
      card_id: c.id,
      cartao: nameMap.get(c.id) || c.institution || c.name || "Cartão",
      due_date: ciclo.due_date,
      due_estimada: ciclo.due_estimada,
      close_date: ciclo.close_date,
      close_estimada: ciclo.close_estimada,
      total_amount: ciclo.total,
      minimum_payment: null,
      qtdCompras: ciclo.qtdCompras,
      totalComprasNovas: ciclo.totalComprasNovas,
      qtdComprasNovas: ciclo.qtdComprasNovas,
      totalParcelasProjetadas: ciclo.totalParcelasProjetadas,
      qtdParcelasProjetadas: ciclo.qtdParcelasProjetadas,
      status: "OPEN",
      origem: "ciclo_atual",
    });
  }

  resultado.sort((a, b) => {
    const da = a.due_date || "9999-12-31";
    const dbDate = b.due_date || "9999-12-31";
    return da.localeCompare(dbDate) || (b.total_amount - a.total_amount);
  });

  return resultado;
}

function faturas(db) {
  const accCards = carregarContasCartao(db);
  const nameMap = formatarNomesCartoes(accCards);
  return montarFaturasAbertas(db, accCards, nameMap, null);
}

function faturasResumo(db, { ano = null, cardId = null } = {}) {
  const filtroCard = cardId && cardId !== "todos" ? String(cardId) : null;
  const anoAtual = String(new Date().getFullYear());
  const hojeIso = new Date().toISOString().slice(0, 10);

  // 1) Cartões de crédito conhecidos (accounts + eventuais órfãos em bills)
  const accCards = carregarContasCartao(db);
  const rawCardsMap = new Map();
  for (const c of accCards) {
    rawCardsMap.set(c.id, {
      id: c.id,
      nome: c.name || "Cartão",
      instituicao: c.institution || null,
      balance: Number(c.balance) || 0,
      owner: c.owner || null,
      holder_type: c.holder_type || null,
      due_date: c.due_date || null,
      close_date: c.close_date || null,
      credit_limit: c.credit_limit ?? null,
      available_credit_limit: c.available_credit_limit ?? null,
      minimum_payment: c.minimum_payment ?? null,
    });
  }
  const billCardIds = db.prepare("SELECT DISTINCT card_id FROM bills WHERE card_id IS NOT NULL").all();
  for (const r of billCardIds) {
    if (!rawCardsMap.has(r.card_id)) {
      rawCardsMap.set(r.card_id, {
        id: r.card_id,
        nome: "Cartão",
        instituicao: null,
        balance: 0,
        owner: null,
        holder_type: null,
        due_date: null,
        close_date: null,
        credit_limit: null,
        available_credit_limit: null,
        minimum_payment: null,
      });
    }
  }
  const cardNameMap = formatarNomesCartoes([...rawCardsMap.values()]);

  // 2) Anos disponíveis (bills + compras no cartão)
  const anosSet = new Set([anoAtual]);
  const billYears = db.prepare(
    "SELECT DISTINCT strftime('%Y', COALESCE(due_date, close_date)) AS y FROM bills WHERE COALESCE(due_date, close_date) IS NOT NULL"
  ).all();
  for (const r of billYears) { if (r.y && /^\d{4}$/.test(r.y)) anosSet.add(r.y); }
  const cardIds = [...rawCardsMap.keys()];
  if (cardIds.length) {
    const ph = cardIds.map(() => "?").join(",");
    const txYears = db.prepare(
      `SELECT DISTINCT strftime('%Y', date) AS y FROM transactions WHERE account_id IN (${ph}) AND amount < 0 AND date IS NOT NULL`
    ).all(...cardIds);
    for (const r of txYears) { if (r.y && /^\d{4}$/.test(r.y)) anosSet.add(r.y); }
  }
  const anosDisponiveis = [...anosSet].sort((a, b) => b.localeCompare(a));
  const anoRef = ano && /^\d{4}$/.test(String(ano)) ? String(ano) : (anosDisponiveis[0] || anoAtual);

  // 3) Faturas em aberto (oficiais OPEN/futuras + compras do ciclo atual sem fatura fechada)
  const ciclosPorCard = new Map();
  for (const c of accCards) {
    ciclosPorCard.set(c.id, calcularCicloAbertoCartao(db, c, hojeIso));
  }
  const todasAbertas = montarFaturasAbertas(db, accCards, cardNameMap, null, ciclosPorCard, hojeIso);
  const abertas = filtroCard ? todasAbertas.filter((f) => f.card_id === filtroCard) : todasAbertas;
  const abertasTotal = abertas.reduce((s, f) => s + (Number(f.total_amount) || 0), 0);
  const proxObj = abertas.find((f) => f.due_date) || null;
  const proximoVencimento = proxObj?.due_date || null;
  const proximoVencimentoEstimado = Boolean(proxObj?.due_estimada);

  const abertasPorCard = new Map();
  for (const f of todasAbertas) {
    const prev = abertasPorCard.get(f.card_id);
    if (!prev) {
      abertasPorCard.set(f.card_id, {
        total: Number(f.total_amount) || 0,
        due_date: f.due_date || null,
        due_estimada: Boolean(f.due_estimada),
        close_date: f.close_date || null,
        close_estimada: Boolean(f.close_estimada),
        minimum_payment: f.minimum_payment ?? null,
        origem: f.origem || "fatura",
      });
    } else {
      prev.total += Number(f.total_amount) || 0;
      if (!prev.due_date && f.due_date) {
        prev.due_date = f.due_date;
        prev.due_estimada = Boolean(f.due_estimada);
      }
      if (!prev.close_date && f.close_date) {
        prev.close_date = f.close_date;
        prev.close_estimada = Boolean(f.close_estimada);
      }
      if (prev.minimum_payment === null && f.minimum_payment !== null) prev.minimum_payment = f.minimum_payment;
    }
  }

  const cartoes = [...rawCardsMap.values()].map((c) => {
    const openInfo = abertasPorCard.get(c.id);
    const ciclo = ciclosPorCard.get(c.id);
    const faturaAtual = openInfo ? Number(openInfo.total.toFixed(2)) : 0;
    return {
      id: c.id,
      nome: cardNameMap.get(c.id) || c.instituicao || c.nome || "Cartão",
      instituicao: c.instituicao,
      balance: Number(c.balance.toFixed(2)),
      faturaAtual,
      qtdComprasAtual: ciclo?.qtdCompras || 0,
      totalComprasNovas: ciclo?.totalComprasNovas ?? 0,
      qtdComprasNovas: ciclo?.qtdComprasNovas ?? 0,
      totalParcelasProjetadas: openInfo?.origem === "fatura" ? 0 : (ciclo?.totalParcelasProjetadas ?? 0),
      qtdParcelasProjetadas: openInfo?.origem === "fatura" ? 0 : (ciclo?.qtdParcelasProjetadas ?? 0),
      origemAtual: openInfo?.origem || null,
      due_date: openInfo?.due_date || ciclo?.due_date || null,
      due_estimada: Boolean(openInfo ? openInfo.due_estimada : ciclo?.due_estimada),
      close_date: openInfo?.close_date || ciclo?.close_date || null,
      close_estimada: Boolean(openInfo ? openInfo.close_estimada : ciclo?.close_estimada),
      credit_limit: c.credit_limit ?? null,
      available_credit_limit: c.available_credit_limit ?? null,
      minimum_payment: openInfo?.origem === "fatura" ? openInfo.minimum_payment : null,
    };
  });

  const parcelamentos = montarResumoParcelamentos(
    db,
    accCards,
    cardNameMap,
    ciclosPorCard,
    todasAbertas,
    filtroCard,
    hojeIso
  );

  let cartaoSelecionado = filtroCard ? (cartoes.find((c) => c.id === filtroCard) || null) : null;

  // 3b) Compras do ciclo atual (somente quando um cartão específico estiver selecionado)
  let comprasAbertas = [];
  if (filtroCard) {
    const cicloSel = ciclosPorCard.get(filtroCard);
    comprasAbertas = cicloSel ? cicloSel.compras : [];
    if (cartaoSelecionado && cicloSel) {
      cartaoSelecionado = {
        ...cartaoSelecionado,
        cicloDesde: cicloSel.cicloDesde,
        cicloPorFechamento: cicloSel.cicloPorFechamento,
      };
    }
  }

  // 4) Faturas oficiais do ano (abertas + fechadas/passadas)
  const billsAnoSql = filtroCard
    ? `SELECT b.id, b.card_id, ac.name AS cartao, ac.institution AS instituicao,
              b.due_date, b.close_date, b.total_amount, b.minimum_payment, b.status
       FROM bills b LEFT JOIN accounts ac ON ac.id = b.card_id
       WHERE b.card_id = ? AND strftime('%Y', COALESCE(b.due_date, b.close_date)) = ?
       ORDER BY COALESCE(b.due_date, b.close_date) DESC`
    : `SELECT b.id, b.card_id, ac.name AS cartao, ac.institution AS instituicao,
              b.due_date, b.close_date, b.total_amount, b.minimum_payment, b.status
       FROM bills b LEFT JOIN accounts ac ON ac.id = b.card_id
       WHERE strftime('%Y', COALESCE(b.due_date, b.close_date)) = ?
       ORDER BY COALESCE(b.due_date, b.close_date) DESC`;
  const billsAno = filtroCard
    ? db.prepare(billsAnoSql).all(filtroCard, anoRef)
    : db.prepare(billsAnoSql).all(anoRef);

  const oficiaisPorMes = new Map();
  for (const b of billsAno) {
    const dt = String(b.due_date || b.close_date || "");
    const mes = dt.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(mes)) continue;
    const prev = oficiaisPorMes.get(mes) || { total: 0, qtd: 0 };
    prev.total += Math.max(0, Number(b.total_amount) || 0);
    prev.qtd += 1;
    oficiaisPorMes.set(mes, prev);
  }

  // 5) Compras no cartão de crédito no ano (fallback mensal + médias por categoria)
  const txCardSql = filtroCard
    ? `SELECT t.id, t.account_id, ac.name AS cartao, ac.institution AS instituicao,
              t.date, t.amount, COALESCE(NULLIF(TRIM(t.category), ''), 'Outros') AS category
       FROM transactions t
       JOIN accounts ac ON ac.id = t.account_id
       WHERE t.account_id = ?
         AND (UPPER(COALESCE(ac.type, '')) LIKE '%CREDIT%' OR UPPER(COALESCE(ac.subtype, '')) = 'CREDIT_CARD')
         AND strftime('%Y', t.date) = ?
         AND t.amount < 0
         AND COALESCE(t.category, '') <> 'Transferências'
       ORDER BY t.date DESC`
    : `SELECT t.id, t.account_id, ac.name AS cartao, ac.institution AS instituicao,
              t.date, t.amount, COALESCE(NULLIF(TRIM(t.category), ''), 'Outros') AS category
       FROM transactions t
       JOIN accounts ac ON ac.id = t.account_id
       WHERE (UPPER(COALESCE(ac.type, '')) LIKE '%CREDIT%' OR UPPER(COALESCE(ac.subtype, '')) = 'CREDIT_CARD')
         AND strftime('%Y', t.date) = ?
         AND t.amount < 0
         AND COALESCE(t.category, '') <> 'Transferências'
       ORDER BY t.date DESC`;
  const txCards = filtroCard
    ? db.prepare(txCardSql).all(filtroCard, anoRef)
    : db.prepare(txCardSql).all(anoRef);

  const comprasPorMes = new Map();
  const catMap = new Map();
  const mesesComComprasSet = new Set();
  let totalComprasAno = 0;

  for (const tx of txCards) {
    const val = Math.abs(Number(tx.amount) || 0);
    if (val <= 0) continue;
    const mes = String(tx.date || "").slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(mes)) continue;
    mesesComComprasSet.add(mes);
    totalComprasAno += val;

    let mEntry = comprasPorMes.get(mes);
    if (!mEntry) {
      mEntry = { total: 0, qtd: 0, porCartao: new Map() };
      comprasPorMes.set(mes, mEntry);
    }
    mEntry.total += val;
    mEntry.qtd += 1;
    const cPrev = mEntry.porCartao.get(tx.account_id) || {
      card_id: tx.account_id,
      cartao: tx.cartao || "Cartão",
      instituicao: tx.instituicao || null,
      total: 0,
      qtd: 0,
    };
    cPrev.total += val;
    cPrev.qtd += 1;
    mEntry.porCartao.set(tx.account_id, cPrev);

    let catEntry = catMap.get(tx.category);
    if (!catEntry) {
      catEntry = { categoria: tx.category, totalAno: 0, qtdTransacoes: 0, meses: new Map() };
      catMap.set(tx.category, catEntry);
    }
    catEntry.totalAno += val;
    catEntry.qtdTransacoes += 1;
    catEntry.meses.set(mes, (catEntry.meses.get(mes) || 0) + val);
  }

  // 6) Série de 12 meses (oficial quando houver, senão compras no cartão)
  const meses = [];
  for (let i = 1; i <= 12; i++) {
    const mes = `${anoRef}-${String(i).padStart(2, "0")}`;
    const oficial = oficiaisPorMes.get(mes);
    const compras = comprasPorMes.get(mes);
    const valorOficial = oficial ? Number(oficial.total.toFixed(2)) : 0;
    const valorCompras = compras ? Number(compras.total.toFixed(2)) : 0;
    let total = 0;
    let origem = "vazio";
    if (valorOficial > 0) {
      total = valorOficial;
      origem = "fatura";
    } else if (valorCompras > 0) {
      total = valorCompras;
      origem = "compras";
    }
    meses.push({
      mes,
      total,
      valorOficial,
      valorCompras,
      qtdFaturas: oficial?.qtd || 0,
      qtdCompras: compras?.qtd || 0,
      origem,
    });
  }

  const mesesComMov = meses.filter((m) => m.total > 0);
  const totalAno = Number(meses.reduce((s, m) => s + m.total, 0).toFixed(2));
  const mesesAtivos = mesesComMov.length;
  const mediaFatura = mesesAtivos > 0 ? Number((totalAno / mesesAtivos).toFixed(2)) : 0;

  let maiorMes = null;
  let menorMes = null;
  if (mesesComMov.length) {
    const mx = mesesComMov.reduce((a, b) => (b.total > a.total ? b : a));
    const mn = mesesComMov.reduce((a, b) => (b.total < a.total ? b : a));
    maiorMes = {
      mes: mx.mes,
      total: mx.total,
      origem: mx.origem,
      acimaMediaPct: mediaFatura > 0 ? Math.round(((mx.total - mediaFatura) / mediaFatura) * 100) : 0,
    };
    menorMes = { mes: mn.mes, total: mn.total, origem: mn.origem };
  }

  // 7) Médias mensais por categoria (denominador = meses reais com compras no cartão)
  const mesesComCompras = Math.max(1, mesesComComprasSet.size);
  const categorias = [...catMap.values()].map((c) => {
    let picoMes = null;
    for (const [m, v] of c.meses.entries()) {
      if (!picoMes || v > picoMes.valor) picoMes = { mes: m, valor: Number(v.toFixed(2)) };
    }
    return {
      categoria: c.categoria,
      totalAno: Number(c.totalAno.toFixed(2)),
      mediaMensal: Number((c.totalAno / mesesComCompras).toFixed(2)),
      pctTotal: totalComprasAno > 0 ? Number(((c.totalAno / totalComprasAno) * 100).toFixed(1)) : 0,
      qtdTransacoes: c.qtdTransacoes,
      mesesAtivos: c.meses.size,
      picoMes,
    };
  }).sort((a, b) => b.totalAno - a.totalAno);

  // 8) Histórico unificado (faturas atuais em aberto + oficiais abertas/fechadas + fallback compras mensais)
  const historico = [];
  const cicloAtualCardMes = new Set();
  for (const ab of abertas) {
    if (ab.origem !== "ciclo_atual") continue;
    if (anoRef !== anoAtual) continue;
    const abMes = hojeIso.slice(0, 7);
    cicloAtualCardMes.add(`${ab.card_id}:${abMes}`);
    historico.push({
      id: ab.id,
      mes: abMes,
      card_id: ab.card_id,
      cartao: ab.cartao,
      instituicao: rawCardsMap.get(ab.card_id)?.instituicao || null,
      due_date: ab.due_date || null,
      due_estimada: Boolean(ab.due_estimada),
      close_date: ab.close_date || null,
      close_estimada: Boolean(ab.close_estimada),
      total_amount: ab.total_amount,
      minimum_payment: null,
      qtdCompras: ab.qtdCompras ?? (comprasPorMes.get(abMes)?.porCartao.get(ab.card_id)?.qtd || 0),
      qtdComprasNovas: ab.qtdComprasNovas ?? null,
      qtdParcelasProjetadas: ab.qtdParcelasProjetadas ?? 0,
      origem: "ciclo_atual",
      statusLabel: "Fatura atual",
      statusKind: "aberta",
      isPico: Boolean(maiorMes && abMes === maiorMes.mes),
      vsMediaPct: mediaFatura > 0 ? Math.round(((ab.total_amount - mediaFatura) / mediaFatura) * 100) : null,
    });
  }

  for (const b of billsAno) {
    const dt = String(b.due_date || b.close_date || "");
    const mes = dt.slice(0, 7);
    const total = Number(b.total_amount) || 0;
    const isOpen = String(b.status || "").toUpperCase() === "OPEN" || (b.due_date && b.due_date.slice(0, 10) >= hojeIso);
    historico.push({
      id: b.id,
      mes,
      card_id: b.card_id,
      cartao: cardNameMap.get(b.card_id) || b.instituicao || b.cartao || "Cartão",
      instituicao: b.instituicao || null,
      due_date: b.due_date || null,
      due_estimada: false,
      close_date: b.close_date || null,
      close_estimada: false,
      total_amount: Number(total.toFixed(2)),
      minimum_payment: b.minimum_payment ?? null,
      qtdCompras: comprasPorMes.get(mes)?.porCartao.get(b.card_id)?.qtd || 0,
      origem: "fatura",
      statusLabel: isOpen ? "Aberta" : "Fechada",
      statusKind: isOpen ? "aberta" : "fechada",
      isPico: Boolean(maiorMes && mes === maiorMes.mes),
      vsMediaPct: mediaFatura > 0 ? Math.round(((total - mediaFatura) / mediaFatura) * 100) : null,
    });
  }

  for (const m of meses) {
    if (m.valorOficial > 0 || m.valorCompras <= 0) continue;
    const entry = comprasPorMes.get(m.mes);
    if (!entry) continue;
    for (const c of entry.porCartao.values()) {
      if (cicloAtualCardMes.has(`${c.card_id}:${m.mes}`)) continue;
      const tot = Number(c.total.toFixed(2));
      historico.push({
        id: `tx:${m.mes}:${c.card_id}`,
        mes: m.mes,
        card_id: c.card_id,
        cartao: cardNameMap.get(c.card_id) || c.instituicao || c.cartao || "Cartão",
        instituicao: c.instituicao,
        due_date: null,
        due_estimada: false,
        close_date: null,
        close_estimada: false,
        total_amount: tot,
        minimum_payment: null,
        qtdCompras: c.qtd,
        origem: "compras",
        statusLabel: "Compras no cartão",
        statusKind: "compras",
        isPico: Boolean(maiorMes && m.mes === maiorMes.mes),
        vsMediaPct: mediaFatura > 0 ? Math.round(((m.total - mediaFatura) / mediaFatura) * 100) : null,
      });
    }
  }

  historico.sort((a, b) => {
    const oa = a.statusKind === "aberta" ? 0 : 1;
    const ob = b.statusKind === "aberta" ? 0 : 1;
    if (oa !== ob) return oa - ob;
    const ka = a.due_date || `${a.mes}-99`;
    const kb = b.due_date || `${b.mes}-99`;
    return kb.localeCompare(ka) || (b.total_amount - a.total_amount);
  });

  return {
    ano: anoRef,
    anosDisponiveis,
    cartoes,
    cardId: filtroCard || "todos",
    cartaoSelecionado,
    abertas,
    comprasAbertas,
    parcelamentos,
    resumo: {
      abertasTotal: Number(abertasTotal.toFixed(2)),
      abertasQtd: abertas.length,
      proximoVencimento,
      proximoVencimentoEstimado,
      totalAno,
      mesesAtivos,
      mediaFatura,
      maiorMes,
      menorMes,
      totalComprasAno: Number(totalComprasAno.toFixed(2)),
      mesesComCompras: mesesComComprasSet.size,
      principalCategoria: categorias[0] || null,
    },
    meses,
    categorias,
    historico,
  };
}

function syncInfo(db) {
  const rows = db.prepare("SELECT key, value FROM meta").all();
  const meta = {};
  for (const r of rows) meta[r.key] = r.value;

  const consents = Object.keys(meta).filter((k) => k.startsWith("consent_")).map((k) => meta[k]).sort();
  const statuses = Object.keys(meta).filter((k) => k.startsWith("status_")).map((k) => meta[k]);

  let lastSyncSummary = null;
  if (meta.last_sync_summary) {
    try { lastSyncSummary = JSON.parse(meta.last_sync_summary); } catch { lastSyncSummary = null; }
  }

  return {
    lastSyncAt: meta.last_sync_at || null,
    consentExpiresAt: consents.length ? consents[0] : null,
    statuses,
    itens: consents.length,
    lastSyncSummary,
  };
}

module.exports = {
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
};
