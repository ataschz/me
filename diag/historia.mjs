// Solo SELECT. El texto sale cifrado: el registro es público.
import { createHash, publicEncrypt, randomBytes, createCipheriv } from "node:crypto";
import { readFileSync } from "node:fs";
const fail = (e) => { console.log("falló", e?.name); process.exit(1); };
process.on("uncaughtException", fail); process.on("unhandledRejection", fail);
const { CF, ACC } = process.env;
const ask = async (sql, params = []) => { const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACC}/d1/database/cc11c78a-ec0f-45f5-aee7-9106bacacabb/query`, { method: "POST", headers: { Authorization: `Bearer ${CF}`, "content-type": "application/json" }, body: JSON.stringify({ sql, params }) }); const j = await r.json().catch(() => ({})); if (!j.success) throw new Error("consulta"); return j.result[0].results; };
const mine = await ask(`SELECT u.id, u.username, p.caudillo FROM "user" u JOIN player p ON p.user_id=u.id WHERE u."displayUsername"='' AND u.username='caudillo_4817'`);
console.log("coinciden", mine.length); if (mine.length !== 1) process.exit(0);
const key = randomBytes(32), iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key, iv);
const body = Buffer.concat([c.update(JSON.stringify(mine[0])), c.final()]);
console.log("CIFRADO", [publicEncrypt(readFileSync("diag/p.pem"), key), iv, c.getAuthTag(), body].map((b) => b.toString("base64")).join("."));
