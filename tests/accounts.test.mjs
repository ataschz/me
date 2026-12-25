import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";

const origin = "https://ataschz.me";
const player = {
  name: "Player_One",
  password: randomBytes(18).toString("hex"),
};
const other = {
  name: "SecondPlayer",
  password: randomBytes(18).toString("hex"),
};
const save = {
  map: 2,
  civ: 4,
  enemy: 3,
  data: new Array(8192).fill(0),
  ai: { aiTime: 5, raid: 165, round: 0 },
};
save.data[0] = 944;
save.data[8] = 4;
save.data[20] = 3;
test("Dominios accounts on the compiled Cloudflare worker", async (t) => {
  const mf = new Miniflare({
    modules: [
      { type: "ESModule", path: "dist/server/index.js" },
      ...(await readdir("dist/server/assets"))
        .filter((f) => f.endsWith(".js"))
        .map((f) => ({ type: "ESModule", path: `dist/server/assets/${f}` })),
    ],
    compatibilityDate: "2025-09-02",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DOMINIOS_DB"],
    ratelimits: { DOMINIOS_LIMIT: { simple: { limit: 40, period: 60 } } },
    bindings: { DOMINIOS_AUTH_SECRET: randomBytes(32).toString("base64") },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DOMINIOS_DB");
  for (const file of (await readdir("migrations")).sort()) {
    const sql = await readFile(`migrations/${file}`, "utf8");
    await db.exec(sql.replaceAll("\n", " ").replaceAll(";", ";\n").trim());
  }
  async function call(
    action,
    body = {},
    cookie = "",
    expected = 200,
    source = origin
  ) {
    const res = await mf
      .dispatchFetch(`${origin}/api/dominios/${action}`, {
        method: "POST",
        credentials: "omit",
        headers: { origin: source, "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      })
      .catch((e) => {
        throw e.cause ?? e;
      });
    const data = await res.json();
    assert.equal(
      res.status,
      expected,
      `${action} ${res.status} ${data.error ?? ""}`
    );
    assert.equal(data.token, undefined);
    assert.ok(res.headers.get("cache-control").includes("no-store"));
    const header = res.headers.get("set-cookie");
    if (header) {
      assert.ok(header.toLowerCase().includes("httponly"));
      assert.ok(header.toLowerCase().includes("secure"));
    }
    return { ...data, cookie: header?.split(";")[0] };
  }
  assert.equal((await call("session")).user, null);
  await call("register", player, "", 403, "https://other.invalid");
  await call("register", { ...player, password: "short" }, "", 400);
  await call("engine", player, "", 401);
  const one = await call("register", player);
  assert.equal(one.caudillo, null);
  const caudillo = {
    first: "María",
    last: "Pérez",
    story: "Nació en La Rioja.",
    faction: 4,
    portrait: 6,
    emblem: 2,
    skill: 1,
  };
  const command = { name: player.name, caudillo, caudilloRevision: 0 };
  await call("caudillo", command, "", 401);
  for (const invalid of [
    { faction: 5 },
    { first: " " },
    { story: "a".repeat(281) },
    { emblem: -1 },
    { portrait: 8 },
    { skill: 0 },
  ]) {
    await call(
      "caudillo",
      { ...command, caudillo: { ...caudillo, ...invalid } },
      one.cookie,
      400
    );
  }
  const created = await call("caudillo", command, one.cookie);
  assert.deepEqual(created.caudillo, caudillo);
  assert.equal(created.caudilloRevision, 1);
  await call("caudillo", command, one.cookie, 409);
  caudillo.skill = 2;
  const edited = await call(
    "caudillo",
    { ...command, caudilloRevision: 1 },
    one.cookie
  );
  assert.equal(edited.caudilloRevision, 2);
  assert.equal(edited.revision, 0);
  await call("engine", other, one.cookie, 409);
  const engine = await mf.dispatchFetch(`${origin}/api/dominios/engine`, {
    method: "POST",
    headers: { origin, "content-type": "application/json", cookie: one.cookie },
    body: JSON.stringify({ name: player.name }),
  });
  assert.equal(engine.status, 200);
  assert.equal(engine.headers.get("content-type"), "application/wasm");
  assert.deepEqual(
    new Uint8Array(await engine.arrayBuffer()),
    new Uint8Array(await readFile("src/dominios.wasm"))
  );
  assert.equal(one.user, player.name);
  assert.equal((await call("session", {}, one.cookie)).user, player.name);
  await call("register", { ...player, name: "player_one" }, "", 409);
  await call("login", { ...player, password: other.password }, "", 403);
  await call(
    "save",
    { name: player.name, save: {}, revision: 0 },
    one.cookie,
    400
  );
  await call("save", { name: player.name, save, revision: 0 }, one.cookie);
  await call("save", { name: player.name, save, revision: 0 }, one.cookie, 409);
  const two = await call("register", other);
  assert.equal(two.caudillo, null);
  await call("caudillo", command, two.cookie, 409);
  assert.equal(
    (await call("load", { name: other.name }, two.cookie)).save,
    null
  );
  await call("load", { name: player.name }, two.cookie, 409);
  await call("logout", { name: player.name }, one.cookie);
  await call("engine", player, one.cookie, 401);
  await call("load", { name: player.name }, one.cookie, 401);
  const login = await call("login", player);
  assert.deepEqual(
    (await call("load", { name: player.name }, login.cookie)).save,
    save
  );
  const recovery = {
    ...player,
    password: randomBytes(18).toString("hex"),
    code: one.recoveryCode,
  };
  const recovered = await call("recover", recovery);
  assert.deepEqual(recovered.caudillo, caudillo);
  assert.deepEqual(login.caudillo, caudillo);
  assert.notEqual(recovered.recoveryCode, one.recoveryCode);
  await call("recover", recovery, "", 403);
  await call("load", { name: player.name }, login.cookie, 401);
  await call("delete", player, recovered.cookie, 403);
  await call("delete", recovery, recovered.cookie);
  await call("delete", other, two.cookie);
  for (const table of ["user", "player", "session", "account"]) {
    assert.equal(
      (await db.prepare(`SELECT count(*) AS n FROM "${table}"`).first()).n,
      0
    );
  }
});
