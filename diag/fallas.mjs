// Solo SELECT. Lo que imprime es público: errores del programa sin textos entre comillas ni números de cuenta, y totales.
const fail = (e) => { console.log("falló", e?.name); process.exit(1); };
process.on("uncaughtException", fail); process.on("unhandledRejection", fail);
const { CF, ACC } = process.env;
const ask = async (sql, params = []) => { const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACC}/d1/database/cc11c78a-ec0f-45f5-aee7-9106bacacabb/query`, { method: "POST", headers: { Authorization: `Bearer ${CF}`, "content-type": "application/json" }, body: JSON.stringify({ sql, params }) }); const j = await r.json().catch(() => ({})); if (!j.success) throw new Error("consulta"); return j.result[0].results; };
const end = Date.UTC(2026, 11, 30, 20, 35), at = (t) => new Date(t < 1e12 ? t * 1000 : t).toISOString().slice(5, 16);
const clean = (t) => t.replace(/"[^"]*"|«[^»]*»|“[^”]*”/g, '"…"').replace(/[A-Za-z0-9]{24,}/g, "…").replace(/\S+@\S+/g, "…").slice(0, 170);
for (const r of await ask("SELECT day, SUM(n) AS n, COUNT(*) AS k FROM fault WHERE day>='2026-12-27' GROUP BY day ORDER BY day")) console.log(r.day, "errores", r.n, "distintos", r.k);
const old = new Set((await ask("SELECT DISTINCT text FROM fault WHERE day<'2026-12-30'")).map((r) => r.text));
for (const r of await ask("SELECT text, n, last FROM fault WHERE day='2026-12-30' ORDER BY last DESC LIMIT 14")) console.log(at(r.last), r.last * (r.last < 1e12 ? 1000 : 1) >= end ? "DESPUES" : "antes", old.has(r.text) ? "ya estaba" : "nuevo", "x" + r.n, clean(r.text));
for (const r of await ask("SELECT day, COUNT(*) AS n, SUM(CASE WHEN last>=? THEN 1 ELSE 0 END) AS k FROM visit WHERE day>='2026-12-28' GROUP BY day ORDER BY day", [end])) console.log(r.day, "caudillos que entraron", r.n, "de ellos desde el fin de la gracia", r.k > 0 && r.k < 3 ? "<3" : r.k);
