// ============================================================
// Google Apps Script — Webhook de Backup do Fini no Google Drive
// Pasta destino: My Drive/Backups/Fini (ID: 1PvoYCvlCcd4CDxQbT5EFyLXt4HWL5ICk)
//
// Como ativar em 1 minuto:
// 1. Acesse https://script.google.com -> Novo projeto
// 2. Cole este código e substitua TROQUE_POR_UM_TOKEN_SECRETO por um token forte
// 3. Clique em Implantar -> Nova implantação -> App da Web
//    - Executar como: Eu
//    - Quem pode acessar: Qualquer pessoa
// 4. Copie a URL gerada e coloque no .env do servidor:
//    BACKUP_CLOUD_WEBHOOK_URL=https://script.google.com/macros/s/.../exec
//    BACKUP_CLOUD_WEBHOOK_TOKEN=MESMO_TOKEN_AQUI
// ============================================================

const FOLDER_ID = "1PvoYCvlCcd4CDxQbT5EFyLXt4HWL5ICk";
const WEBHOOK_TOKEN = "TROQUE_POR_UM_TOKEN_SECRETO";

function doPost(e) {
  try {
    const body = JSON.parse((e.postData && e.postData.contents) || "{}");
    if (!body.token || body.token !== WEBHOOK_TOKEN) {
      return jsonOut({ ok: false, error: "Token inválido" });
    }
    if (!body.filename || !body.dataBase64) {
      return jsonOut({ ok: false, error: "filename e dataBase64 são obrigatórios" });
    }

    const folder = DriveApp.getFolderById(FOLDER_ID);
    const bytes = Utilities.base64Decode(body.dataBase64);
    const blob = Utilities.newBlob(bytes, "application/octet-stream", body.filename);
    const created = folder.createFile(blob);

    // Retenção automática: mantém apenas os últimos N arquivos fini-backup-*.db
    const keep = Math.max(1, parseInt(body.keep || "15", 10) || 15);
    const files = [];
    const it = folder.getFiles();
    while (it.hasNext()) {
      const f = it.next();
      if (/^fini-backup-.*\.db$/i.test(f.getName())) {
        files.push(f);
      }
    }
    files.sort((a, b) => b.getDateCreated().getTime() - a.getDateCreated().getTime());
    for (let i = keep; i < files.length; i++) {
      files[i].setTrashed(true);
    }

    return jsonOut({
      ok: true,
      fileId: created.getId(),
      folderName: folder.getName(),
      filesCount: Math.min(files.length, keep),
    });
  } catch (err) {
    return jsonOut({ ok: false, error: err.message });
  }
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
