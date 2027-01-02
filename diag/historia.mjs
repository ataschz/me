// Solo SELECT. El texto sale cifrado: el registro es público.
import { createHash, publicEncrypt, randomBytes, createCipheriv } from "node:crypto";
const fail = (e) => { console.log("falló", e?.name); process.exit(1); };
process.on("uncaughtException", fail); process.on("unhandledRejection", fail);
const { CF, ACC } = process.env;
const ask = async (sql, params = []) => { const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACC}/d1/database/cc11c78a-ec0f-45f5-aee7-9106bacacabb/query`, { method: "POST", headers: { Authorization: `Bearer ${CF}`, "content-type": "application/json" }, body: JSON.stringify({ sql, params }) }); const j = await r.json().catch(() => ({})); if (!j.success) throw new Error("consulta"); return j.result[0].results; };
const mine = await ask(`SELECT u.id, u.username, p.caudillo FROM "user" u JOIN player p ON p.user_id=u.id WHERE u."displayUsername"='' AND u.username='caudillo_4817'`);
console.log("coinciden", mine.length); if (mine.length !== 1) process.exit(0);
const key = randomBytes(32), iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key, iv);
const body = Buffer.concat([c.update(JSON.stringify(mine[0])), c.final()]);
console.log("CIFRADO", [publicEncrypt(Buffer.from("LS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUlJQklqQU5CZ2txaGtpRzl3MEJBUUVGQUFPQ0FROEFNSUlCQ2dLQ0FRRUFtalNUN1ZYeEMrM01nblUxajBBUgpJWVlwc3A1UXlwaWlmeFNPNTd5ZVRDNDZTdGRaNjhxSmllNjJTdzhINmg0dmZlVFJVTlJRWDQ2V2F5NWVmamEyCkFlTGEwT2ZyeWJVWVE1a1hJekpSUTVESFZyQUgrU2lWVHRiYXpMUEhPdlJsbVNGWjZCd3crMEc1enZ2d1FwOFcKa2liZ01qVXM3RmtUOFdkK1pjbTBRczhZdXJOdkVubGNmUTd1eXRIOWlvOXl3WVYyUjlQWWNheHFFMFRNQXFWOQpNQnlBdERoKzZwR3g1YjVuY0JGQUlGNnVzMXMzanA0eVJHNk5zbTFuUWdXcVNxTkdNNldiaXVVV1FzL09YN0UwClRVcG03dkd6OWtsaFFlRE9idHVvYnhKbC8wSTFVSjEvTUMxeGUxeXpOdDhMalBVOW1IVWdCQ1dYbkNzbFg5ODYKcVFJREFRQUIKLS0tLS1FTkQgUFVCTElDIEtFWS0tLS0tCg==", "base64"), key), iv, c.getAuthTag(), body].map((b) => b.toString("base64")).join("."));
