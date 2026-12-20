// ============================================================
// src/carteira.js
// Módulo de Operações (Compra/Venda), Preço Médio e Simulador
// Com regras de corretagem da XP Investimentos:
//   - FII / Fiagro / Tesouro Direto / Renda Fixa / Cripto: R$ 0,00
//   - Ações (incluindo Units), ETFs e BDRs: R$ 4,90 por ordem
// ============================================================

const ETFS_CONHECIDOS = new Set([
  "BOVA11", "IVVB11", "SMAL11", "HASH11", "NASD11", "XINA11",
  "DIVO11", "SPXI11", "GOLD11", "BITH11", "ETHE11", "QBTC11",
  "SOLH11", "DEFI11", "WEB311", "FIND11", "GOVE11", "MATB11",
  "ISUS11", "BRAX11", "ECOO11", "SMAC11", "TECK11", "SHOT11",
  "CHIP11", "EURP11", "ASIA11", "ACWI11", "WRLD11", "USAL11"
]);

// Units na B3 terminam em 11, mas são Ações (pagam corretagem de Ações na XP)
const UNITS_ACOES = new Set([
  "TAEE11", "ALUP11", "BRBI11", "SANB11", "KLBN11", "ENGI11",
  "SAPR11", "BPAC11", "IGTI11", "TIET11", "AESB11", "BIDI11",
  "SULA11", "PPLA11", "MODL11", "RNEW11"
]);

// Mapeamento de ISIN do Tesouro Direto no Pluggy para o nome do título
const TESOURO_ISIN_MAP = {
  "BRSTNCNTB6A3": "TESOURO IPCA+ 2029",
  "BRSTNCNTB0O7": "TESOURO IPCA+ 2035",
  "BRSTNCNTB476": "TESOURO IPCA+ 2050",
};

const TAXA_CORRETAGEM_XP_PADRAO = 4.90;

function normalizarAtivo(rawTicker) {
  const limpo = String(rawTicker || "").trim().replace(/\s+/g, " ");
  if (!limpo) return { ativo: "", tickerOriginal: "" };
  const upper = limpo.toUpperCase();
  if (upper.startsWith("TESOURO")) {
    // Padroniza capitalização ex: "Tesouro IPCA+ 2050"
    const formatado = limpo.replace(/^tesouro\s+/i, "Tesouro ").replace(/ipca\+/i, "IPCA+");
    return { ativo: formatado, tickerOriginal: formatado };
  }
  // Remove sufixo F do mercado fracionário (ex: TAEE11F -> TAEE11, SAPR4F -> SAPR4)
  const base = upper.replace(/^([A-Z]{4}\d{1,2})F$/, "$1");
  return { ativo: base, tickerOriginal: upper };
}

function classificarAtivoB3(rawTicker, classeForcada = null) {
  const { ativo, tickerOriginal } = normalizarAtivo(rawTicker);
  const upper = ativo.toUpperCase();

  let classe = classeForcada;
  if (!classe) {
    if (upper.startsWith("TESOURO")) {
      classe = "Tesouro";
    } else if ([
      "BTC", "ETH", "SOL", "USDT", "USDC", "BNB", "XRP", "ADA", "DOGE", "LINK",
      "AVAX", "MATIC", "POL", "DOT", "LTC", "TRX", "TON", "SUI", "ARB", "OP",
      "UNI", "AAVE", "NEAR", "APT", "FDUSD", "PAXG", "WBTC", "STETH",
      "BITCOIN", "ETHEREUM", "SOLANA",
    ].includes(upper)) {
      classe = "Criptoativos";
    } else if (ETFS_CONHECIDOS.has(upper)) {
      classe = "ETF";
    } else if (UNITS_ACOES.has(upper)) {
      classe = "Ações";
    } else if (/^[A-Z]{4}3[12345]$/.test(upper)) {
      classe = "BDR";
    } else if (/^[A-Z]{4}1[12]$/.test(upper)) {
      classe = "Fundo Imobiliário";
    } else if (/^[A-Z]{4}[345678]$/.test(upper)) {
      classe = "Ações";
    } else if (upper.startsWith("CDB") || upper.startsWith("LCI") || upper.startsWith("LCA")) {
      classe = "CDB";
    } else {
      classe = "Ações";
    }
  }

  // Regra XP Investimentos:
  // - Ações (lote padrão ou fracionário/Units), ETFs e BDRs: R$ 4,90 por ordem
  // - FIIs/Fiagros, Tesouro Direto, CDB e Criptoativos: Taxa Zero (R$ 0,00)
  const cobraCorretagemXP = ["Ações", "ETF", "BDR"].includes(classe);
  const taxaXP = cobraCorretagemXP ? TAXA_CORRETAGEM_XP_PADRAO : 0;

  return { ativo, tickerOriginal, classe, taxaXP };
}

function usuarioUsaXP(db) {
  if (!db) return false;
  try {
    const hasXpAcc = db.prepare("SELECT 1 FROM accounts WHERE LOWER(COALESCE(institution, '')) LIKE '%xp%' LIMIT 1").get();
    if (hasXpAcc) return true;
    const hasXpInv = db.prepare("SELECT 1 FROM investments WHERE LOWER(COALESCE(institution, '')) LIKE '%xp%' LIMIT 1").get();
    if (hasXpInv) return true;
    const hasTaxa = db.prepare("SELECT 1 FROM inv_operacoes WHERE COALESCE(taxa_corretagem, 0) > 0 LIMIT 1").get();
    if (hasTaxa) return true;
  } catch { /* noop */ }
  return false;
}

function registerCarteira(app) {
  // Calcula a carteira consolidada + preço médio + cruzamento com Pluggy para o db do usuário
  function calcularCarteira(db, incluirTaxas = true) {
    const ops = db.prepare(`
      SELECT *
      FROM inv_operacoes
      ORDER BY mes_ano ASC, CASE WHEN tipo = 'compra' THEN 0 ELSE 1 END ASC, ordem_cronologica ASC, id ASC
    `).all();

    // Busca saldos atuais sincronizados via Pluggy (se houver)
    let pluggyRows = [];
    try {
      pluggyRows = db.prepare("SELECT name, code, type, subtype, balance FROM investments WHERE COALESCE(balance, 0) > 0").all();
    } catch (_) {}

    const saldoPorTicker = {};
    for (const inv of pluggyRows) {
      const code = String(inv.code || "").trim().toUpperCase();
      const name = String(inv.name || "").trim().toUpperCase();
      if (TESOURO_ISIN_MAP[code]) {
        const chaveTesouro = TESOURO_ISIN_MAP[code];
        saldoPorTicker[chaveTesouro] = (saldoPorTicker[chaveTesouro] || 0) + (inv.balance || 0);
      }
      if (code) saldoPorTicker[code] = (saldoPorTicker[code] || 0) + (inv.balance || 0);
      if (name && name !== code) saldoPorTicker[name] = (saldoPorTicker[name] || 0) + (inv.balance || 0);
    }

    const ativosMap = {};
    const opsEnriquecidas = [];

    let totalComprasBruto = 0;
    let totalVendasBruto = 0;
    let totalTaxasXP = 0;

    for (const op of ops) {
      const chave = op.ativo.toUpperCase();
      if (!ativosMap[chave]) {
        const padrao = classificarAtivoB3(op.ativo, op.classe);
        ativosMap[chave] = {
          ativo: op.ativo,
          classe: op.classe || padrao.classe,
          taxaPadraoXP: padrao.taxaXP,
          cotas: 0,
          cotasCompradas: 0,
          cotasVendidas: 0,
          custoSemTaxas: 0,
          custoComTaxas: 0,
          comprasBrutoHistorico: 0,
          comprasComTaxasHistorico: 0,
          totalVendidoBruto: 0,
          totalVendidoLiquido: 0,
          taxasAcumuladas: 0,
          taxasCompra: 0,
          taxasVenda: 0,
          lucroRealizadoComTaxas: 0,
          lucroRealizadoSemTaxas: 0,
          qtdOperacoes: 0,
          qtdCompras: 0,
          qtdVendas: 0,
          primeiraOperacaoMes: op.mes_ano,
          ultimaOperacaoMes: op.mes_ano,
          ultimoPrecoCompra: op.preco_unitario,
        };
      }

      const st = ativosMap[chave];
      const qtd = Number(op.cotas) || 0;
      const preco = Number(op.preco_unitario) || 0;
      const bruto = Number(op.valor_bruto) || Number((qtd * preco).toFixed(2));
      const taxa = Number(op.taxa_corretagem) || 0;

      st.qtdOperacoes += 1;
      if (op.mes_ano > st.ultimaOperacaoMes) st.ultimaOperacaoMes = op.mes_ano;
      if (op.mes_ano < st.primeiraOperacaoMes) st.primeiraOperacaoMes = op.mes_ano;
      st.taxasAcumuladas += taxa;
      totalTaxasXP += taxa;

      let pmMomentoComTaxas = st.cotas > 0 ? st.custoComTaxas / st.cotas : 0;
      let pmMomentoSemTaxas = st.cotas > 0 ? st.custoSemTaxas / st.cotas : 0;
      let resultadoOpComTaxas = null;
      let resultadoOpSemTaxas = null;

      if (op.tipo === "compra") {
        st.qtdCompras += 1;
        st.cotas = Number((st.cotas + qtd).toFixed(8));
        st.cotasCompradas = Number((st.cotasCompradas + qtd).toFixed(8));
        st.custoSemTaxas += bruto;
        st.custoComTaxas += bruto + taxa;
        st.comprasBrutoHistorico += bruto;
        st.comprasComTaxasHistorico += bruto + taxa;
        st.taxasCompra += taxa;
        st.ultimoPrecoCompra = preco;
        totalComprasBruto += bruto;

        pmMomentoComTaxas = st.cotas > 0 ? st.custoComTaxas / st.cotas : preco;
        pmMomentoSemTaxas = st.cotas > 0 ? st.custoSemTaxas / st.cotas : preco;
      } else {
        // Venda: o Preço Médio NÃO se altera; reduz-se proporcionalmente o custo das cotas vendidas
        st.qtdVendas += 1;
        const pmBaseCom = st.cotas > 0
          ? (st.custoComTaxas / st.cotas)
          : (st.cotasCompradas > 0 ? st.comprasComTaxasHistorico / st.cotasCompradas : preco);
        const pmBaseSem = st.cotas > 0
          ? (st.custoSemTaxas / st.cotas)
          : (st.cotasCompradas > 0 ? st.comprasBrutoHistorico / st.cotasCompradas : preco);

        const liquidoVenda = bruto - taxa;
        resultadoOpComTaxas = liquidoVenda - (qtd * pmBaseCom);
        resultadoOpSemTaxas = bruto - (qtd * pmBaseSem);

        st.lucroRealizadoComTaxas += resultadoOpComTaxas;
        st.lucroRealizadoSemTaxas += resultadoOpSemTaxas;
        st.cotasVendidas = Number((st.cotasVendidas + qtd).toFixed(8));
        st.totalVendidoBruto += bruto;
        st.totalVendidoLiquido += liquidoVenda;
        st.taxasVenda += taxa;
        totalVendasBruto += bruto;

        st.cotas = Math.max(0, Number((st.cotas - qtd).toFixed(8)));
        st.custoComTaxas = st.cotas * pmBaseCom;
        st.custoSemTaxas = st.cotas * pmBaseSem;
        pmMomentoComTaxas = pmBaseCom;
        pmMomentoSemTaxas = pmBaseSem;
      }

      opsEnriquecidas.push({
        ...op,
        valor_liquido: op.tipo === "compra" ? (bruto + taxa) : (bruto - taxa),
        pm_apos_com_taxas: pmMomentoComTaxas,
        pm_apos_sem_taxas: pmMomentoSemTaxas,
        pm_apos: incluirTaxas ? pmMomentoComTaxas : pmMomentoSemTaxas,
        resultado_venda: incluirTaxas ? resultadoOpComTaxas : resultadoOpSemTaxas,
        resultado_venda_com_taxas: resultadoOpComTaxas,
        resultado_venda_sem_taxas: resultadoOpSemTaxas,
      });
    }

    const proventosPorAtivo = {};
    try {
      const provRows = db.prepare(`
        SELECT UPPER(ativo) AS ativo_up,
               SUM(valor) AS total,
               SUM(CASE WHEN data_pagamento >= date('now', '-365 days') THEN valor ELSE 0 END) AS total_12m
        FROM inv_proventos
        GROUP BY UPPER(ativo)
      `).all();
      for (const pr of provRows) {
        proventosPorAtivo[pr.ativo_up] = {
          total: Number(pr.total) || 0,
          total12m: Number(pr.total_12m) || 0,
        };
      }
    } catch { /* tabela inv_proventos ainda não inicializada */ }

    const posicoes = Object.values(ativosMap).map((st) => {
      const emCarteira = st.cotas > 0.00000001;
      const pmComTaxas = emCarteira
        ? (st.custoComTaxas / st.cotas)
        : (st.cotasCompradas > 0 ? st.comprasComTaxasHistorico / st.cotasCompradas : 0);
      const pmSemTaxas = emCarteira
        ? (st.custoSemTaxas / st.cotas)
        : (st.cotasCompradas > 0 ? st.comprasBrutoHistorico / st.cotasCompradas : 0);

      const precoMedio = incluirTaxas ? pmComTaxas : pmSemTaxas;
      const custoTotal = incluirTaxas ? st.custoComTaxas : st.custoSemTaxas;

      const saldoPluggy = saldoPorTicker[st.ativo.toUpperCase()] || 0;
      const temCotacaoPluggy = emCarteira && saldoPluggy > 0;
      const precoAtual = temCotacaoPluggy ? (saldoPluggy / st.cotas) : null;
      const valorMercadoAtual = temCotacaoPluggy ? saldoPluggy : custoTotal;
      const resultadoAtual = temCotacaoPluggy ? (saldoPluggy - custoTotal) : null;
      const resultadoAtualPct = (temCotacaoPluggy && custoTotal > 0)
        ? ((saldoPluggy - custoTotal) / custoTotal) * 100
        : null;

      // Preço de venda de equilíbrio (break-even) já descontando a taxa de venda da XP
      const precoEquilibrioVenda = emCarteira
        ? ((custoTotal + st.taxaPadraoXP) / st.cotas)
        : pmComTaxas;

      const pmVenda = st.cotasVendidas > 0 ? (st.totalVendidoBruto / st.cotasVendidas) : null;
      const lucroRealizado = incluirTaxas ? st.lucroRealizadoComTaxas : st.lucroRealizadoSemTaxas;
      const provStats = proventosPorAtivo[st.ativo.toUpperCase()] || { total: 0, total12m: 0 };
      const yocPct = (emCarteira && custoTotal > 0 && provStats.total > 0)
        ? (provStats.total / custoTotal) * 100
        : null;
      const yoc12mPct = (emCarteira && custoTotal > 0 && provStats.total12m > 0)
        ? (provStats.total12m / custoTotal) * 100
        : null;

      return {
        ativo: st.ativo,
        classe: st.classe,
        emCarteira,
        cotas: st.cotas,
        cotasCompradas: st.cotasCompradas,
        cotasVendidas: st.cotasVendidas,
        precoMedio,
        precoMedioComTaxas: pmComTaxas,
        precoMedioSemTaxas: pmSemTaxas,
        custoTotal,
        custoTotalComTaxas: st.custoComTaxas,
        custoTotalSemTaxas: st.custoSemTaxas,
        comprasBrutoHistorico: st.comprasBrutoHistorico,
        taxasAcumuladas: st.taxasAcumuladas,
        taxaPadraoXP: st.taxaPadraoXP,
        temCotacaoPluggy,
        saldoPluggy: temCotacaoPluggy ? saldoPluggy : null,
        precoAtual,
        valorMercadoAtual,
        resultadoAtual,
        resultadoAtualPct,
        precoEquilibrioVenda,
        ultimoPrecoCompra: st.ultimoPrecoCompra,
        precoMedioVenda: pmVenda,
        totalVendidoBruto: st.totalVendidoBruto,
        lucroRealizado,
        lucroRealizadoComTaxas: st.lucroRealizadoComTaxas,
        lucroRealizadoSemTaxas: st.lucroRealizadoSemTaxas,
        qtdOperacoes: st.qtdOperacoes,
        qtdCompras: st.qtdCompras,
        qtdVendas: st.qtdVendas,
        primeiraOperacaoMes: st.primeiraOperacaoMes,
        ultimaOperacaoMes: st.ultimaOperacaoMes,
        proventosTotal: provStats.total,
        proventos12m: provStats.total12m,
        yocPct,
        yoc12mPct,
      };
    });

    // Ordena: ativos em carteira primeiro (por maior custo investido), depois encerrados
    posicoes.sort((a, b) => {
      if (a.emCarteira !== b.emCarteira) return a.emCarteira ? -1 : 1;
      if (a.emCarteira) return b.custoTotal - a.custoTotal;
      return b.ultimaOperacaoMes.localeCompare(a.ultimaOperacaoMes);
    });

    const ativas = posicoes.filter((p) => p.emCarteira);
    const encerradas = posicoes.filter((p) => !p.emCarteira);

    const custoTotalComTaxas = ativas.reduce((s, p) => s + p.custoTotalComTaxas, 0);
    const custoTotalSemTaxas = ativas.reduce((s, p) => s + p.custoTotalSemTaxas, 0);
    const custoTotalCarteira = incluirTaxas ? custoTotalComTaxas : custoTotalSemTaxas;

    const lucroRealizadoTotal = posicoes.reduce(
      (s, p) => s + (incluirTaxas ? p.lucroRealizadoComTaxas : p.lucroRealizadoSemTaxas),
      0
    );

    // Soma de rentabilidade sobre ativos que possuem cotação Pluggy
    const ativasComPluggy = ativas.filter((p) => p.temCotacaoPluggy);
    const custoAtivasComPluggy = ativasComPluggy.reduce((s, p) => s + p.custoTotal, 0);
    const mercadoAtivasComPluggy = ativasComPluggy.reduce((s, p) => s + p.saldoPluggy, 0);
    const lucroNaoRealizado = mercadoAtivasComPluggy - custoAtivasComPluggy;
    const rentabilidadeCarteiraPct = custoAtivasComPluggy > 0
      ? (lucroNaoRealizado / custoAtivasComPluggy) * 100
      : 0;

    // Resumo por classe de ativo em carteira
    const porClasseMap = {};
    for (const p of ativas) {
      if (!porClasseMap[p.classe]) {
        porClasseMap[p.classe] = { classe: p.classe, custoTotal: 0, ativos: 0 };
      }
      porClasseMap[p.classe].custoTotal += p.custoTotal;
      porClasseMap[p.classe].ativos += 1;
    }
    const porClasse = Object.values(porClasseMap)
      .map((c) => ({
        ...c,
        pct: custoTotalCarteira > 0 ? (c.custoTotal / custoTotalCarteira) * 100 : 0,
      }))
      .sort((a, b) => b.custoTotal - a.custoTotal);

    const mesesDisponiveis = [...new Set(ops.map((o) => o.mes_ano))].sort().reverse();
    const anosDisponiveis = [...new Set(mesesDisponiveis.map((m) => m.slice(0, 4)))].sort().reverse();
    const ativosDisponiveis = posicoes.map((p) => p.ativo).sort((a, b) => a.localeCompare(b, "pt-BR"));

    return {
      incluirTaxas,
      usaTaxaXP: usuarioUsaXP(db),
      resumo: {
        custoTotalCarteira,
        custoTotalComTaxas,
        custoTotalSemTaxas,
        totalComprasBruto,
        totalComprasComTaxas: totalComprasBruto + ops.filter((o) => o.tipo === "compra").reduce((s, o) => s + (o.taxa_corretagem || 0), 0),
        totalVendasBruto,
        lucroRealizadoTotal,
        totalTaxasXP,
        qtdOrdensComTaxa: ops.filter((o) => (o.taxa_corretagem || 0) > 0).length,
        totalOperacoes: ops.length,
        ativosEmCarteira: ativas.length,
        ativosEncerrados: encerradas.length,
        custoAtivasComPluggy,
        mercadoAtivasComPluggy,
        lucroNaoRealizado,
        rentabilidadeCarteiraPct,
      },
      porClasse,
      posicoes,
      operacoes: opsEnriquecidas.reverse(), // Mais recentes primeiro para exibição
      mesesDisponiveis,
      anosDisponiveis,
      ativosDisponiveis,
    };
  }

  // GET /api/carteira?incluirTaxas=1
  app.get("/api/carteira", async (req) => {
    const incluirTaxas = req.query.incluirTaxas !== "0" && req.query.incluirTaxas !== "false";
    return calcularCarteira(req.userDb, incluirTaxas);
  });

  // GET /api/carteira/classificar?ativo=TAEE11
  app.get("/api/carteira/classificar", async (req) => {
    const raw = (req.query.ativo || "").trim();
    const info = classificarAtivoB3(raw, req.query.classe || null);
    const usaXP = usuarioUsaXP(req.userDb);
    return {
      ...info,
      usaTaxaXP: usaXP,
      taxaSugerida: usaXP ? info.taxaXP : 0,
    };
  });

  // POST /api/carteira/operacoes -> adiciona nova compra ou venda
  app.post("/api/carteira/operacoes", async (req, reply) => {
    const db = req.userDb;
    const body = req.body || {};
    const rawAtivo = String(body.ativo || "").trim();
    const tipo = body.tipo === "venda" ? "venda" : "compra";
    const cotas = Number(body.cotas);
    const precoUnitario = Number(body.preco_unitario);
    const mesAno = String(body.mes_ano || "").trim();

    if (!rawAtivo) return reply.code(400).send({ error: "Informe o código do ativo (ex: PETR4, MXRF11)." });
    if (!Number.isFinite(cotas) || cotas <= 0) return reply.code(400).send({ error: "Informe uma quantidade de cotas válida (> 0)." });
    if (!Number.isFinite(precoUnitario) || precoUnitario < 0) return reply.code(400).send({ error: "Informe um preço unitário válido." });
    if (!/^\d{4}-\d{2}$/.test(mesAno)) return reply.code(400).send({ error: "Informe o mês/ano no formato YYYY-MM." });

    const info = classificarAtivoB3(rawAtivo, body.classe || null);
    const usaXP = usuarioUsaXP(db);
    const taxa = body.taxa_corretagem !== undefined && body.taxa_corretagem !== "" && body.taxa_corretagem !== null
      ? Math.max(0, Number(body.taxa_corretagem) || 0)
      : (usaXP ? info.taxaXP : 0);
    const valorBruto = body.valor_bruto !== undefined && Number(body.valor_bruto) > 0
      ? Number(body.valor_bruto)
      : Number((cotas * precoUnitario).toFixed(2));

    const maxOrd = db.prepare("SELECT COALESCE(MAX(ordem_cronologica), 0) AS m FROM inv_operacoes").get().m;
    const obs = (body.observacoes || "").trim() || (info.tickerOriginal !== info.ativo ? `Mercado fracionário (${info.tickerOriginal})` : null);

    const res = db.prepare(`
      INSERT INTO inv_operacoes
        (ativo, ticker_original, classe, tipo, cotas, preco_unitario, taxa_corretagem, valor_bruto, mes_ano, ordem_cronologica, observacoes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      info.ativo,
      info.tickerOriginal,
      info.classe,
      tipo,
      cotas,
      precoUnitario,
      taxa,
      valorBruto,
      mesAno,
      maxOrd + 1,
      obs
    );

    return { ok: true, id: Number(res.lastInsertRowid), ativo: info.ativo, classe: info.classe, taxa_corretagem: taxa };
  });

  // PUT /api/carteira/operacoes/:id -> edita operação existente
  app.put("/api/carteira/operacoes/:id", async (req, reply) => {
    const db = req.userDb;
    const id = Number(req.params.id);
    const atual = db.prepare("SELECT * FROM inv_operacoes WHERE id = ?").get(id);
    if (!atual) return reply.code(404).send({ error: "Operação não encontrada." });

    const body = req.body || {};
    const rawAtivo = body.ativo !== undefined ? String(body.ativo).trim() : atual.ativo;
    const tipo = body.tipo === "venda" ? "venda" : (body.tipo === "compra" ? "compra" : atual.tipo);
    const cotas = body.cotas !== undefined ? Number(body.cotas) : atual.cotas;
    const precoUnitario = body.preco_unitario !== undefined ? Number(body.preco_unitario) : atual.preco_unitario;
    const mesAno = body.mes_ano !== undefined ? String(body.mes_ano).trim() : atual.mes_ano;

    if (!rawAtivo || !Number.isFinite(cotas) || cotas <= 0 || !Number.isFinite(precoUnitario) || precoUnitario < 0 || !/^\d{4}-\d{2}$/.test(mesAno)) {
      return reply.code(400).send({ error: "Dados inválidos para atualizar a operação." });
    }

    const info = classificarAtivoB3(rawAtivo, body.classe || atual.classe);
    const taxa = body.taxa_corretagem !== undefined && body.taxa_corretagem !== "" && body.taxa_corretagem !== null
      ? Math.max(0, Number(body.taxa_corretagem) || 0)
      : atual.taxa_corretagem;
    const valorBruto = Number((cotas * precoUnitario).toFixed(2));
    const obs = body.observacoes !== undefined ? (String(body.observacoes).trim() || null) : atual.observacoes;

    db.prepare(`
      UPDATE inv_operacoes
      SET ativo = ?, ticker_original = ?, classe = ?, tipo = ?, cotas = ?, preco_unitario = ?,
          taxa_corretagem = ?, valor_bruto = ?, mes_ano = ?, observacoes = ?
      WHERE id = ?
    `).run(
      info.ativo,
      info.tickerOriginal,
      info.classe,
      tipo,
      cotas,
      precoUnitario,
      taxa,
      valorBruto,
      mesAno,
      obs,
      id
    );

    return { ok: true, id };
  });

  // DELETE /api/carteira/operacoes/:id -> remove uma operação (e evita reimportar se veio do Pluggy)
  app.delete("/api/carteira/operacoes/:id", async (req) => {
    const db = req.userDb;
    const id = Number(req.params.id);
    const atual = db.prepare("SELECT pluggy_tx_id FROM inv_operacoes WHERE id = ?").get(id);
    if (atual && atual.pluggy_tx_id) {
      db.prepare("INSERT OR IGNORE INTO inv_operacoes_ignoradas (pluggy_tx_id) VALUES (?)").run(atual.pluggy_tx_id);
    }
    db.prepare("DELETE FROM inv_operacoes WHERE id = ?").run(id);
    return { ok: true };
  });

  return { calcularCarteira };
}

registerCarteira.classificarAtivoB3 = classificarAtivoB3;
registerCarteira.usuarioUsaXP = usuarioUsaXP;
module.exports = registerCarteira;
