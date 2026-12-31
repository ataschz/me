// Solo SELECT. Lo que imprime es público: ni nombres ni números de cuenta.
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
const bad = (t) => /semita|jud[ií]/i.test(t ?? "");
console.log("nombre igual al usuario", u.name.toLowerCase() === u.username, "correo de usuario", u.email.endsWith("@players.invalid"));
for (const r of await ask('SELECT "providerId" AS p, COUNT(*) AS n FROM account WHERE "userId"=? GROUP BY 1', [u.id])) console.log("entra con", r.p, r.n);
const s = await ask('SELECT COUNT(*) AS n FROM session WHERE "userId"=? AND "expiresAt">?', [u.id, new Date().toISOString()]); console.log("sesiones abiertas", s[0].n);
const [p] = await ask("SELECT caudillo FROM player WHERE user_id=?", [u.id]);
const c = p?.caudillo ? JSON.parse(p.caudillo) : null; console.log("tiene caudillo", !!c, "su nombre también ofende", bad(c?.name), "la historia", bad(c?.story));
const v = await ask("SELECT MAX(day) AS d FROM visit WHERE user_id=?", [u.id]); console.log("última visita", v[0].d);
console.log("otros nombres a mirar", all.filter((o) => o !== u && bad(o.name)).length);
