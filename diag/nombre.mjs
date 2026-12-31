// Cambia el nombre de una cuenta. Lo que imprime es público: ni nombres ni números de cuenta.
import { createHash } from "node:crypto";
const fail = (e) => { console.log("falló", e?.name, e?.message === "consulta" ? "consulta" : ""); process.exit(1); };
process.on("uncaughtException", fail); process.on("unhandledRejection", fail);
const { CF, ACC } = process.env;
const ask = async (sql, params = []) => { const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACC}/d1/database/cc11c78a-ec0f-45f5-aee7-9106bacacabb/query`, { method: "POST", headers: { Authorization: `Bearer ${CF}`, "content-type": "application/json" }, body: JSON.stringify({ sql, params }) }); const j = await r.json().catch(() => ({})); if (!j.success) throw new Error("consulta"); return j.result[0].results; };
const mark = "deb0f481104ecd8035f1948bfdbfadc5302cf3ffa0879062dd7f755213608600";
const all = await ask('SELECT id, name, username, "displayUsername" AS shown, email FROM "user" WHERE username IS NOT NULL');
const mine = all.filter((u) => createHash("sha256").update(u.username).digest("hex") === mark);
console.log("coinciden", mine.length);
const [u] = mine; if (!u) process.exit(0);
const name = "Caudillo_4817";
if (mine.length !== 1 || all.some((o) => o.username === name.toLowerCase())) throw new Error("consulta");
await ask(`UPDATE "user" SET name=?1, username=lower(?1), "displayUsername"='' WHERE id=?2 AND username=?3`, [name, u.id, u.username]);
const [now] = await ask('SELECT name, username, "displayUsername" AS shown FROM "user" WHERE id=?', [u.id]);
console.log("cambiado", now.name === name && now.username === name.toLowerCase() && now.shown === "");
