import { randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { Miniflare } from "miniflare";

export const origin = "https://ataschz.me";

/** The compiled worker, with everything production gives it. */
export async function site(t, bindings = {}, turns = 150) {
  const assets = await readdir("dist/server/assets");
  const mf = new Miniflare({
    modules: [
      { type: "ESModule", path: "dist/server/index.js" },
      ...assets
        .filter((f) => f.endsWith(".js"))
        .map((f) => ({ type: "ESModule", path: `dist/server/assets/${f}` })),
      ...assets
        .filter((f) => f.endsWith(".wasm"))
        .map((f) => ({
          type: "CompiledWasm",
          path: `dist/server/assets/${f}`,
        })),
    ],
    compatibilityDate: "2025-09-02",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DOMINIOS_DB"],
    durableObjects: {
      DOMINIOS_SALA: { className: "Sala", useSQLite: true },
      DOMINIOS_MUNDO: { className: "Mundo", useSQLite: true },
      DOMINIOS_BATALLA: { className: "Batalla", useSQLite: true },
    },
    ratelimits: {
      DOMINIOS_LIMIT: { simple: { limit: 40, period: 60 } },
      DOMINIOS_JUEGO: { simple: { limit: turns, period: 60 } },
    },
    bindings: {
      DOMINIOS_AUTH_SECRET: randomBytes(32).toString("base64"),
      ...bindings,
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DOMINIOS_DB");
  for (const file of (await readdir("migrations")).sort()) {
    const sql = await readFile(`migrations/${file}`, "utf8");
    await db.exec(sql.replaceAll("\n", " ").replaceAll(";", ";\n").trim());
  }
  return { db, mf };
}

/** Waits for messages of a room, in order. */
export function listen(res, patience = 5000) {
  const socket = res.webSocket;
  if (!socket) {
    return { status: res.status };
  }
  const inbox = [];
  const waiting = [];
  socket.addEventListener("message", ({ data }) => {
    inbox.push(JSON.parse(data));
    for (const check of waiting) {
      check();
    }
  });
  socket.accept();
  const next = (want) =>
    new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`Missing ${want}`)),
        patience
      );
      const check = () => {
        const n = inbox.findIndex(want);
        if (n >= 0) {
          clearTimeout(timeout);
          waiting.splice(waiting.indexOf(check), 1);
          resolve(inbox.splice(0, n + 1).at(-1));
        }
      };
      waiting.push(check);
      check();
    });
  return {
    next,
    close: () => socket.close(1000),
    send: (m) => socket.send(JSON.stringify(m)),
  };
}
