// Pide la copia de la noche ahora: suma un horario por unos minutos y después lo saca. Solo muestra fechas y tamaños.
const fail = (e) => { console.log("falló", e?.name, e?.message); process.exitCode = 1; };
const { CF, API, ACC } = process.env, base = `https://api.cloudflare.com/client/v4/accounts/${ACC}`;
const call = async (path, token, init = {}) => { const r = await fetch(base + path, { ...init, headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" } }); const j = await r.json().catch(() => ({})); if (!j.success) throw new Error(path.split("/")[1] + " " + r.status); return j.result; };
const ask = async (sql) => (await call("/d1/database/cc11c78a-ec0f-45f5-aee7-9106bacacabb/query", CF, { method: "POST", body: JSON.stringify({ sql }) }))[0].results;
const copies = () => ask("SELECT day, COUNT(*) AS parts, SUM(LENGTH(data)) AS size FROM backup GROUP BY day ORDER BY day DESC LIMIT 14");
const wait = (ms) => new Promise((d) => setTimeout(d, ms));
const today = () => new Date().toISOString().slice(0, 10), path = "/workers/scripts/caudillos/schedules";
const before = await copies(); console.log("antes", JSON.stringify(before));
if (before.some((c) => c.day === today())) throw new Error("ya hay una de hoy: no se pisa");
const { schedules } = await call(path, API), mine = schedules.map(({ cron }) => ({ cron }));
console.log("horarios", JSON.stringify(mine));
const m = new Date().getUTCMinutes(); if (m > 35) throw new Error("muy cerca del cambio de hora");
const cron = `${m + 4},${m + 11},${m + 19} ${new Date().getUTCHours()} * * *`;
try {
  await call(path, API, { method: "PUT", body: JSON.stringify([...mine, { cron }]) }); console.log("pedida", cron);
  for (let i = 0; i < 130; i++) { await wait(10_000); const c = (await copies()).find((c) => c.day === today()); if (c) { console.log("copia lista", JSON.stringify(c)); break; } if (i === 129) throw new Error("no llegó"); }
} catch (e) { fail(e); } finally { await call(path, API, { method: "PUT", body: JSON.stringify(mine) }); console.log("horarios como estaban", (await call(path, API)).schedules.length); }
// Con otro nombre, la de las 7:17 no la pisa.
if (!process.exitCode) { await wait(15_000); await ask(`UPDATE backup SET day='antes ${today()}' WHERE day='${today()}'`); console.log("quedan", JSON.stringify(await copies()), JSON.stringify(await ask("SELECT day, COUNT(*) AS parts, SUM(LENGTH(data)) AS size FROM backup WHERE day LIKE 'antes%' GROUP BY day"))); }
