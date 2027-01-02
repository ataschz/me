// Vacía la historia de un caudillo, con el OK del dueño. Solo imprime totales.
import { createHash } from "node:crypto";
const fail = (e) => { console.log("falló", e?.name); process.exit(1); };
process.on("uncaughtException", fail); process.on("unhandledRejection", fail);
const { CF, ACC } = process.env;
const ask = async (sql, params = []) => { const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACC}/d1/database/cc11c78a-ec0f-45f5-aee7-9106bacacabb/query`, { method: "POST", headers: { Authorization: `Bearer ${CF}`, "content-type": "application/json" }, body: JSON.stringify({ sql, params }) }); const j = await r.json().catch(() => ({})); if (!j.success) throw new Error("consulta"); return j.result[0]; };
const find = async () => (await ask(`SELECT p.user_id AS id, p.caudillo FROM "user" u JOIN player p ON p.user_id=u.id WHERE u.username='caudillo_4817'`)).results;
const rows = await find(), [r] = rows;
const same = rows.length === 1 && createHash("sha256").update(r.caudillo).digest("hex") === "0a02e2d47a8fab97dfe3063428f68ed43a21d68d89bebe6d6e84ed487b6c58d9";
console.log("coinciden", rows.length, "sin cambios desde la lectura", same); if (!same) process.exit(1);
const done = await ask("UPDATE player SET caudillo=? WHERE user_id=? AND caudillo=?", [JSON.stringify({ ...JSON.parse(r.caudillo), story: "" }), r.id, r.caudillo]);
console.log("filas cambiadas", done.meta.changes);
const a = JSON.parse((await find())[0].caudillo), b = JSON.parse(r.caudillo);
console.log("historia vacía", a.story === "", "lo demás igual", JSON.stringify({ ...a, story: 0 }) === JSON.stringify({ ...b, story: 0 }));
