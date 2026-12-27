import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import test from "node:test";
import { Miniflare, Response } from "miniflare";

test("The game has moved, and the home page stands without Substack", async (t) => {
  const assets = await readdir("dist/server/assets", { recursive: true });
  const mf = new Miniflare({
    modules: [
      { type: "ESModule", path: "dist/server/index.js" },
      ...assets
        .filter((f) => f.endsWith(".js"))
        .map((f) => ({ type: "ESModule", path: `dist/server/assets/${f}` })),
    ],
    compatibilityDate: "2025-09-02",
    compatibilityFlags: ["nodejs_compat"],
    // Substack refuses to answer.
    outboundService: () => new Response("", { status: 429 }),
  });
  t.after(() => mf.dispose());
  const get = (path) =>
    mf.dispatchFetch(`https://ataschz.me${path}`, { redirect: "manual" });
  const leads = async (path) => (await get(path)).headers.get("location");
  assert.equal(
    await leads("/dominios?sala=ABCDE"),
    "https://caudillos.xyz/?sala=ABCDE"
  );
  assert.equal(await leads("/dominios/panel"), "https://caudillos.xyz/panel");
  assert.equal((await get("/api/dominios/session")).status, 410);
  assert.equal((await get("/robots.txt")).status, 200);
  const home = await get("/");
  assert.equal(home.status, 200);
  assert.ok((await home.text()).includes("https://caudillos.xyz"));
});
