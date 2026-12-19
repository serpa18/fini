// ============================================================
// src/backup.js
// Backup seguro multi-usuário em 2 ambientes (HD Local + Google Drive)
//   - Admin: backup completo de master.db + todos os usuários ativos
//   - Usuário comum: backup isolado APENAS do próprio banco (.db + Drive próprio)
//   - Download .db e exportação CSV sempre restritos a req.userDb
// ============================================================

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function csvEscape(v) {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toCSV(headers, rows) {
  const lines = [headers.map(csvEscape).join(",")];
  for (const row of rows) {
    lines.push(row.map(csvEscape).join(","));
  }
  return "\uFEFF" + lines.join("\r\n");
}

function formatTimestampFile(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

function hojeISO(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function listarArquivosBackup(dir, prefixRegex = /^fini-.*\.db$/i) {
  try {
    if (!dir || !fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => prefixRegex.test(f))
      .map((name) => {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        return { name, sizeBytes: st.size, mtimeMs: st.mtimeMs, mtimeIso: new Date(st.mtimeMs).toISOString() };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return [];
  }
}

function limparAntigos(dir, keep = 15, prefixRegex = /^fini-.*\.db$/i) {
  const arqs = listarArquivosBackup(dir, prefixRegex);
  for (let i = keep; i < arqs.length; i++) {
    try {
      fs.unlinkSync(path.join(dir, arqs[i].name));
    } catch { /* noop */ }
  }
}

module.exports = function registerBackup(app, masterStore, userDbManager, helpers = {}) {
  const defaultLocal = path.join(__dirname, "..", "backups", "local");
  const defaultCloudPath = "/app/backups/gdrive";

  function getServerEnvConfig() {
    const localDir = (process.env.BACKUP_DIR_LOCAL || defaultLocal).trim();
    const cloudDirEnv = (process.env.BACKUP_DIR_CLOUD || "").trim();
    const cloudDir = cloudDirEnv || (fs.existsSync(defaultCloudPath) ? defaultCloudPath : "");
    const cloudWebhookUrl = (process.env.BACKUP_CLOUD_WEBHOOK_URL || "").trim();
    const cloudWebhookToken = (process.env.BACKUP_CLOUD_WEBHOOK_TOKEN || "").trim();
    const keep = Math.max(1, parseInt(process.env.BACKUP_KEEP || "15", 10) || 15);
    return { localDir, cloudDir, cloudWebhookUrl, cloudWebhookToken, keep };
  }

  function getUserLocalBackupDir(userId) {
    const { localDir } = getServerEnvConfig();
    return path.join(localDir, "users", userId);
  }

  function gerarSnapshotTemporario(db, prefix = "fini-backup") {
    const fname = `${prefix}-${formatTimestampFile()}.db`;
    const tmpPath = path.join(os.tmpdir(), fname);
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    const escaped = tmpPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
    return { fname, tmpPath };
  }

  function salvarEmDestino(tmpPath, fname, dir, keep, label, prefixRegex = /^fini-.*\.db$/i) {
    if (!dir) {
      return {
        label,
        configured: false,
        ok: false,
        dir: null,
        error: "Pasta não configurada no ambiente",
      };
    }
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      const destPath = path.join(dir, fname);
      fs.copyFileSync(tmpPath, destPath);
      const st = fs.statSync(destPath);
      limparAntigos(dir, keep, prefixRegex);
      const files = listarArquivosBackup(dir, prefixRegex);
      return {
        label,
        configured: true,
        ok: true,
        dir,
        file: fname,
        sizeBytes: st.size,
        filesCount: files.length,
        lastAt: new Date().toISOString(),
        error: null,
      };
    } catch (err) {
      return {
        label,
        configured: true,
        ok: false,
        dir,
        error: err.message,
      };
    }
  }

  async function salvarEmWebhook(tmpPath, fname, webhookUrl, webhookToken, keep) {
    try {
      const buf = fs.readFileSync(tmpPath);
      const res = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: webhookToken,
          filename: fname,
          keep,
          dataBase64: buf.toString("base64"),
        }),
        redirect: "follow",
        signal: AbortSignal.timeout(30000),
      });
      const text = await res.text();
      let data = {};
      try { data = JSON.parse(text); } catch { /* resposta não JSON */ }
      if (!res.ok || data.ok === false) {
        return {
          label: "Google Drive",
          mode: "webhook",
          configured: true,
          ok: false,
          dir: "Google Drive (Webhook)",
          error: data.error || `HTTP ${res.status}`,
        };
      }
      return {
        label: "Google Drive",
        mode: "webhook",
        configured: true,
        ok: true,
        dir: data.folderName ? `Google Drive (${data.folderName})` : "Google Drive (Webhook)",
        file: fname,
        fileId: data.fileId || null,
        sizeBytes: buf.length,
        filesCount: data.filesCount ?? null,
        lastAt: new Date().toISOString(),
        error: null,
      };
    } catch (err) {
      return {
        label: "Google Drive",
        mode: "webhook",
        configured: true,
        ok: false,
        dir: "Google Drive (Webhook)",
        error: err.message,
      };
    }
  }

  async function executarBackupUsuario(user, userDb, origem = "manual") {
    const { keep } = getServerEnvConfig();
    const userLocalDir = getUserLocalBackupDir(user.id);
    const bkpCfg = masterStore.getUserBackupConfig(user) || {};
    const webhookUrl = String(bkpCfg.webhookUrl || "").trim();
    const webhookToken = String(bkpCfg.webhookToken || "").trim();
    const prefix = `fini-backup-${user.id}`;
    const regex = new RegExp(`^fini-backup-${user.id}-.*\\.db$`, "i");

    let tmp = null;
    try {
      tmp = gerarSnapshotTemporario(userDb, prefix);
      const localRes = salvarEmDestino(tmp.tmpPath, tmp.fname, userLocalDir, keep, "Cópia no Servidor", regex);
      const cloudRes = webhookUrl
        ? await salvarEmWebhook(tmp.tmpPath, tmp.fname, webhookUrl, webhookToken, keep)
        : {
            label: "Google Drive Pessoal",
            mode: "webhook",
            configured: false,
            ok: false,
            dir: null,
            error: "Opcional: configure seu webhook do Google Drive em Configurações → Perfil & Backup.",
          };

      const status = {
        origem,
        executedAt: new Date().toISOString(),
        keep,
        local: localRes,
        cloud: cloudRes,
      };
      userDb.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('backup_last_status', ?)").run(JSON.stringify(status));
      if (localRes.ok || cloudRes.ok) {
        userDb.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('backup_last_date', ?)").run(hojeISO());
      }
      return status;
    } finally {
      if (tmp && tmp.tmpPath && fs.existsSync(tmp.tmpPath)) {
        try { fs.unlinkSync(tmp.tmpPath); } catch { /* noop */ }
      }
    }
  }

  async function executarBackupServidor(origem = "manual") {
    const { localDir, cloudDir, cloudWebhookUrl, cloudWebhookToken, keep } = getServerEnvConfig();
    const snapshots = [];
    const ts = formatTimestampFile();
    let localRes = { label: "HD Local", configured: true, ok: false, dir: localDir, error: null };
    let cloudRes = { label: "Google Drive", configured: Boolean(cloudDir || cloudWebhookUrl), ok: false, dir: cloudWebhookUrl ? "Google Drive (Webhook)" : (cloudDir || null), error: null };

    try {
      // 1. Snapshot de master.db
      const masterTmp = path.join(os.tmpdir(), `fini-master-${ts}.db`);
      if (fs.existsSync(masterTmp)) fs.unlinkSync(masterTmp);
      masterStore.masterDb.exec(`VACUUM INTO '${masterTmp.replace(/'/g, "''")}'`);
      snapshots.push({ tmpPath: masterTmp, fname: `fini-master-${ts}.db`, regex: /^fini-master-.*\.db$/i, isMaster: true });

      // 2. Snapshot de cada usuário ativo
      const users = masterStore.listUsers().filter((u) => u.active);
      for (const u of users) {
        const udb = userDbManager.getUserDb(u.id);
        const fname = u.id === "admin"
          ? `fini-backup-${ts}.db`
          : `fini-backup-${u.id}-${ts}.db`;
        const tmpPath = path.join(os.tmpdir(), fname);
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        udb.exec(`VACUUM INTO '${tmpPath.replace(/'/g, "''")}'`);
        snapshots.push({
          tmpPath,
          fname,
          userId: u.id,
          regex: u.id === "admin" ? /^fini-backup-\d{4}-.*\.db$/i : new RegExp(`^fini-backup-${u.id}-.*\\.db$`, "i"),
        });
      }

      // 3. Salva no destino local + nuvem
      let localOkCount = 0;
      let cloudOkCount = 0;
      let lastLocalFile = null;
      let lastCloudFile = null;
      const errosLocal = [];
      const errosCloud = [];

      for (const s of snapshots) {
        const lRes = salvarEmDestino(s.tmpPath, s.fname, localDir, keep, "HD Local", s.regex);
        if (lRes.ok) {
          localOkCount++;
          lastLocalFile = lRes;
        } else if (lRes.error) {
          errosLocal.push(`${s.fname}: ${lRes.error}`);
        }

        const cRes = cloudWebhookUrl
          ? await salvarEmWebhook(s.tmpPath, s.fname, cloudWebhookUrl, cloudWebhookToken, keep)
          : salvarEmDestino(s.tmpPath, s.fname, cloudDir, keep, "Google Drive", s.regex);
        if (cRes.ok) {
          cloudOkCount++;
          lastCloudFile = cRes;
        } else if (cRes.error && cRes.configured) {
          errosCloud.push(`${s.fname}: ${cRes.error}`);
        }
      }

      localRes = {
        label: "HD Local",
        configured: true,
        ok: localOkCount > 0 && errosLocal.length === 0,
        dir: localDir,
        file: lastLocalFile ? lastLocalFile.file : null,
        sizeBytes: lastLocalFile ? lastLocalFile.sizeBytes : 0,
        filesCount: listarArquivosBackup(localDir).length,
        databasesBackedUp: localOkCount,
        lastAt: new Date().toISOString(),
        error: errosLocal.length ? errosLocal.join("; ") : null,
      };

      cloudRes = {
        label: "Google Drive",
        mode: cloudWebhookUrl ? "webhook" : "folder",
        configured: Boolean(cloudDir || cloudWebhookUrl),
        ok: cloudOkCount > 0 && errosCloud.length === 0,
        dir: lastCloudFile ? lastCloudFile.dir : (cloudWebhookUrl ? "Google Drive (Webhook)" : (cloudDir || null)),
        file: lastCloudFile ? lastCloudFile.file : null,
        sizeBytes: lastCloudFile ? lastCloudFile.sizeBytes : 0,
        filesCount: lastCloudFile ? lastCloudFile.filesCount : null,
        databasesBackedUp: cloudOkCount,
        lastAt: new Date().toISOString(),
        error: errosCloud.length ? errosCloud.join("; ") : (!cloudDir && !cloudWebhookUrl ? "Pasta não configurada no ambiente" : null),
      };

      const status = {
        origem,
        executedAt: new Date().toISOString(),
        keep,
        totalDatabases: snapshots.length,
        local: localRes,
        cloud: cloudRes,
      };
      masterStore.setMeta("backup_last_status", JSON.stringify(status));
      if (localRes.ok || cloudRes.ok) {
        masterStore.setMeta("backup_last_date", hojeISO());
      }
      return status;
    } finally {
      for (const s of snapshots) {
        if (s.tmpPath && fs.existsSync(s.tmpPath)) {
          try { fs.unlinkSync(s.tmpPath); } catch { /* noop */ }
        }
      }
    }
  }

  async function executarBackupAutomaticoServidor() {
    try {
      const ultimaData = masterStore.getMeta("backup_last_date");
      if (ultimaData === hojeISO()) return null;
      const res = await executarBackupServidor("automatico");
      console.log(`Backup automático executado (${res.totalDatabases} bancos): Local=${res.local.ok ? "OK" : res.local.error} | Google Drive=${res.cloud.ok ? "OK" : res.cloud.error}`);
      return res;
    } catch (err) {
      console.error("Erro no backup automático:", err.message);
      return null;
    }
  }

  function inspecionarDir(dir, prefixRegex = /^fini-.*\.db$/i) {
    if (!dir) return { configured: false, writable: false, mode: "folder", dir: null, files: [] };
    let writable = false;
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      writable = true;
    } catch { writable = false; }
    return {
      configured: true,
      writable,
      mode: "folder",
      dir,
      files: listarArquivosBackup(dir, prefixRegex).slice(0, 10),
    };
  }

  // GET /api/backup/status
  app.get("/api/backup/status", async (req) => {
    const { localDir, cloudDir, cloudWebhookUrl, keep } = getServerEnvConfig();

    if (req.user && req.user.role === "admin") {
      let lastStatus = null;
      try {
        const raw = masterStore.getMeta("backup_last_status");
        if (raw) lastStatus = JSON.parse(raw);
      } catch { /* noop */ }

      const cloudInfo = cloudWebhookUrl
        ? {
            configured: true,
            writable: true,
            mode: "webhook",
            dir: (lastStatus && lastStatus.cloud && lastStatus.cloud.dir) || "Google Drive (Webhook)",
            files: lastStatus && lastStatus.cloud && lastStatus.cloud.file
              ? [{
                  name: lastStatus.cloud.file,
                  sizeBytes: lastStatus.cloud.sizeBytes || 0,
                  mtimeIso: lastStatus.cloud.lastAt || lastStatus.executedAt,
                }]
              : [],
            filesCount: lastStatus && lastStatus.cloud ? lastStatus.cloud.filesCount : null,
          }
        : inspecionarDir(cloudDir);

      return {
        scope: "admin",
        keep,
        local: inspecionarDir(localDir),
        cloud: cloudInfo,
        lastStatus,
      };
    }

    // Usuário comum: vê SOMENTE o próprio backup isolado
    const userLocalDir = getUserLocalBackupDir(req.user.id);
    const regex = new RegExp(`^fini-backup-${req.user.id}-.*\\.db$`, "i");
    const bkpCfg = masterStore.getUserBackupConfig(req.user) || {};
    const userWebhookUrl = String(bkpCfg.webhookUrl || "").trim();
    let lastStatus = null;
    try {
      const raw = req.userDb.prepare("SELECT value FROM meta WHERE key = 'backup_last_status'").get()?.value;
      if (raw) lastStatus = JSON.parse(raw);
    } catch { /* noop */ }

    const userLocalInfo = inspecionarDir(userLocalDir, regex);
    // Não expõe caminhos absolutos do servidor para usuários comuns
    userLocalInfo.dir = "Armazenamento isolado da sua conta";

    const cloudInfo = userWebhookUrl
      ? {
          configured: true,
          writable: true,
          mode: "webhook",
          dir: (lastStatus && lastStatus.cloud && lastStatus.cloud.dir) || "Google Drive Pessoal (Webhook)",
          files: lastStatus && lastStatus.cloud && lastStatus.cloud.file
            ? [{
                name: lastStatus.cloud.file,
                sizeBytes: lastStatus.cloud.sizeBytes || 0,
                mtimeIso: lastStatus.cloud.lastAt || lastStatus.executedAt,
              }]
            : [],
          filesCount: lastStatus && lastStatus.cloud ? lastStatus.cloud.filesCount : null,
        }
      : { configured: false, writable: false, mode: "webhook", dir: null, files: [] };

    return {
      scope: "user",
      keep,
      local: userLocalInfo,
      cloud: cloudInfo,
      lastStatus,
    };
  });

  // POST /api/backup/run
  app.post("/api/backup/run", async (req) => {
    if (req.user && req.user.role === "admin") {
      return executarBackupServidor("manual");
    }
    return executarBackupUsuario(req.user, req.userDb, "manual");
  });

  // GET /api/backup/download-db -> baixa SOMENTE o SQLite do usuário logado
  app.get("/api/backup/download-db", async (req, reply) => {
    let tmp = null;
    try {
      const prefix = req.user.id === "admin" ? "fini-backup" : `fini-backup-${req.user.id}`;
      tmp = gerarSnapshotTemporario(req.userDb, prefix);
      const buf = fs.readFileSync(tmp.tmpPath);
      reply.header("Content-Type", "application/octet-stream");
      reply.header("Content-Disposition", `attachment; filename="${tmp.fname}"`);
      return reply.send(buf);
    } finally {
      if (tmp && tmp.tmpPath && fs.existsSync(tmp.tmpPath)) {
        try { fs.unlinkSync(tmp.tmpPath); } catch { /* noop */ }
      }
    }
  });

  // GET /api/export/:tipo -> exportação CSV isolada de req.userDb
  app.get("/api/export/:tipo", async (req, reply) => {
    const db = req.userDb;
    const tipo = String(req.params.tipo || "").toLowerCase();
    const tag = hojeISO();
    let csv = "";
    const filename = `fini-${tipo}-${tag}.csv`;

    if (tipo === "transacoes") {
      const rows = db.prepare(`
        SELECT t.date, a.name AS conta, a.institution, t.category, COALESCE(t.manual_category, 0) AS manual,
               t.merchant, t.description, t.amount, t.installment_number, t.total_installments, t.status
        FROM transactions t
        LEFT JOIN accounts a ON a.id = t.account_id
        ORDER BY t.date DESC
      `).all();
      csv = toCSV(
        ["Data", "Conta", "Instituição", "Categoria", "Edição Manual", "Estabelecimento", "Descrição", "Valor", "Parcela", "Total Parcelas", "Status"],
        rows.map((r) => [
          r.date, r.conta || "", r.institution || "", r.category, r.manual ? "Sim" : "Não",
          r.merchant || "", r.description || "", r.amount, r.installment_number ?? "", r.total_installments ?? "", r.status || "",
        ])
      );
    } else if (tipo === "operacoes") {
      const rows = db.prepare(`
        SELECT id, mes_ano, ativo, ticker_original, classe, tipo, cotas, preco_unitario, valor_bruto, taxa_corretagem, observacoes
        FROM inv_operacoes
        ORDER BY mes_ano DESC, id DESC
      `).all();
      csv = toCSV(
        ["ID", "Mês", "Ativo", "Ticker Original", "Classe", "Tipo", "Cotas", "Preço Unitário", "Valor Bruto", "Taxa Corretagem", "Observações"],
        rows.map((r) => [
          r.id, r.mes_ano, r.ativo, r.ticker_original || "", r.classe, r.tipo, r.cotas, r.preco_unitario, r.valor_bruto, r.taxa_corretagem, r.observacoes || "",
        ])
      );
    } else if (tipo === "posicoes") {
      const data = typeof helpers.calcularCarteira === "function"
        ? helpers.calcularCarteira(db, true)
        : { posicoes: [] };
      csv = toCSV(
        ["Ativo", "Classe", "Em Carteira", "Cotas", "Preço Médio (c/ taxas)", "Custo Total", "Valor Mercado", "Resultado", "Resultado %", "Proventos Totais", "YoC %"],
        (data.posicoes || []).map((p) => [
          p.ativo, p.classe, p.emCarteira ? "Sim" : "Encerrada", p.cotas,
          Number(p.precoMedio || 0).toFixed(4),
          Number(p.custoTotal || 0).toFixed(2),
          Number(p.valorMercadoAtual || 0).toFixed(2),
          p.resultadoAtual !== null ? Number(p.resultadoAtual).toFixed(2) : "",
          p.resultadoAtualPct !== null ? Number(p.resultadoAtualPct).toFixed(2) : "",
          Number(p.proventosTotal || 0).toFixed(2),
          p.yocPct !== null ? Number(p.yocPct).toFixed(2) : "",
        ])
      );
    } else if (tipo === "proventos") {
      const rows = db.prepare(`
        SELECT id, data_pagamento, ativo, classe, tipo, valor, cotas_base, origem, descricao
        FROM inv_proventos
        ORDER BY data_pagamento DESC, id DESC
      `).all();
      csv = toCSV(
        ["ID", "Data Pagamento", "Ativo", "Classe", "Tipo", "Valor Líquido", "Cotas Base", "Origem", "Descrição"],
        rows.map((r) => [
          r.id, r.data_pagamento, r.ativo, r.classe, r.tipo, r.valor, r.cotas_base ?? "", r.origem || "", r.descricao || "",
        ])
      );
    } else if (tipo === "cobrancas") {
      const rows = db.prepare(`
        SELECT c.id, c.nome, c.tipo_cobranca, c.valor_mensal, c.dia_cobranca, c.mes_inicio, c.data_vencimento,
               p.mes AS mes_referencia, p.status AS status_pagamento, p.pago_em, c.observacoes
        FROM cob_clientes c
        LEFT JOIN cob_pagamentos p ON p.cliente_id = c.id
        ORDER BY c.nome ASC, p.mes DESC
      `).all();
      csv = toCSV(
        ["ID Cliente", "Cliente", "Tipo", "Valor Base", "Dia Cobrança", "Início", "Vencimento Contrato", "Mês Ref", "Status", "Pago Em", "Observações"],
        rows.map((r) => [
          r.id, r.nome || "", r.tipo_cobranca || "", r.valor_mensal ?? "", r.dia_cobranca ?? "", r.mes_inicio || "", r.data_vencimento || "", r.mes_referencia || "", r.status_pagamento || "", r.pago_em || "", r.observacoes || "",
        ])
      );
    } else if (tipo === "faturas") {
      const rows = db.prepare(`
        SELECT b.due_date, b.close_date, a.name AS cartao, a.institution, b.total_amount, b.minimum_payment, b.status
        FROM bills b
        LEFT JOIN accounts a ON a.id = b.card_id
        ORDER BY b.due_date DESC
      `).all();
      csv = toCSV(
        ["Vencimento", "Fechamento", "Cartão", "Instituição", "Valor Total", "Pagamento Mínimo", "Status"],
        rows.map((r) => [
          r.due_date || "", r.close_date || "", r.cartao || "", r.institution || "", r.total_amount ?? "", r.minimum_payment ?? "", r.status || "",
        ])
      );
    } else {
      reply.code(400);
      return { error: "Tipo de exportação inválido. Use: transacoes, operacoes, posicoes, proventos, faturas ou cobrancas." };
    }

    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="${filename}"`);
    return reply.send(csv);
  });

  return { executarBackupServidor, executarBackupUsuario, executarBackupAutomaticoServidor };
};
