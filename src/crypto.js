// ============================================================
// src/crypto.js
// Criptografia em repouso AES-256-GCM para credenciais por usuário
// ============================================================

const crypto = require("node:crypto");

function createCryptoHelper(masterKeySource) {
  const source = String(masterKeySource || "").trim();
  if (!source) {
    throw new Error("Chave mestra de criptografia não informada.");
  }
  const key = crypto.createHash("sha256").update(source, "utf8").digest();

  function encryptJson(obj) {
    if (obj === null || obj === undefined) return null;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const plain = Buffer.from(JSON.stringify(obj), "utf8");
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
  }

  function decryptJson(payload) {
    if (!payload || typeof payload !== "string") return null;
    if (!payload.startsWith("v1:")) return null;
    const parts = payload.split(":");
    if (parts.length !== 4) return null;
    try {
      const [, ivHex, tagHex, dataHex] = parts;
      const iv = Buffer.from(ivHex, "hex");
      const tag = Buffer.from(tagHex, "hex");
      const data = Buffer.from(dataHex, "hex");
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
      return JSON.parse(plain);
    } catch {
      return null;
    }
  }

  return { encryptJson, decryptJson };
}

module.exports = { createCryptoHelper };
