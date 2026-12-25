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
    durableObjects: {
      DOMINIOS_SALA: { className: "Sala", useSQLite: true },
    },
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
  // A room for two: codes, turns, reconnection, impostors and surrender.
  async function duel(host, guest) {
    const version = "0123456789abcdef";
    const enter = async (cookie, query, source = origin) => {
      const res = await mf.dispatchFetch(
        `${origin}/api/dominios/duelo?${new URLSearchParams({ version, ...query })}`,
        {
          headers: {
            upgrade: "websocket",
            origin: source,
            cookie,
            "cf-connecting-ip": "192.0.2.7",
          },
        }
      );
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
            5000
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
    };
    const type = (t) => (m) => m.t === t;
    assert.equal((await enter("", { mapa: 1 })).status, 401);
    const outside = await enter(host, { mapa: 1 }, "https://other.invalid");
    assert.equal(outside.status, 403);
    assert.equal((await enter(guest.cookie, { mapa: 1 })).status, 400);
    const leader = { ...caudillo, faction: 1, skill: 3 };
    await call(
      "caudillo",
      { name: other.name, caudillo: leader, caudilloRevision: 0 },
      guest.cookie
    );
    const missing = await enter(host, { codigo: "ZZZZZ" });
    assert.ok((await missing.next(type("fin"))).text.includes("no existe"));

    const a = await enter(host, { mapa: 1 });
    const { code } = await a.next(type("sala"));
    assert.equal(code.length, 5);
    const stale = await enter(guest.cookie, {
      codigo: code,
      version: "f".repeat(16),
    });
    assert.ok((await stale.next(type("fin"))).text.includes("versión nueva"));
    let b = await enter(guest.cookie, { codigo: code });
    const [first, second] = [
      await a.next(type("inicio")),
      await b.next(type("inicio")),
    ];
    assert.deepEqual([first.team, second.team, first.map], [0, 1, 1]);
    assert.deepEqual(first.players, second.players);
    assert.equal(first.players[1].caudillo.skill, 3);
    assert.equal(JSON.stringify(first).includes("La Rioja"), false);

    a.send({ t: "listo" });
    b.send({ t: "listo" });
    assert.equal((await a.next(Array.isArray))[0], 1);
    // The room signs each order with the seat it came from.
    b.send({ t: "o", c: [1, [56], 0, 1, 0, 0] });
    b.send({ t: "o", c: [1, ["x"], 0, 1, 0, 0] });
    const ordered = await a.next((m) => Array.isArray(m) && m[1]);
    assert.deepEqual(ordered[1], [[1, [1, [56], 0, 1, 0, 0]]]);
    assert.deepEqual(await b.next((m) => Array.isArray(m) && m[1]), ordered);

    b.close();
    await a.next(type("espera"));
    b = await enter(guest.cookie, { codigo: code });
    const back = await b.next(type("inicio"));
    assert.deepEqual(back.log, [ordered]);
    b.send({ t: "listo" });
    await a.next(type("sigue"));
    assert.equal((await a.next(Array.isArray))[0], back.turn + 1);
    b.send({ t: "adios" });
    const last = await a.next((m) => Array.isArray(m) && m[1]);
    assert.deepEqual(last[1], [[1, [7, [], 0, 0, 0, 0]]]);
    assert.equal((await a.next(Array.isArray))[0], last[0] + 1);
    a.close();
    b.close();

    // Different states on the same turn void the match.
    const c = await enter(host, { mapa: 0 });
    const room = await c.next(type("sala"));
    const d = await enter(guest.cookie, { codigo: room.code });
    await d.next(type("inicio"));
    c.send({ t: "h", n: 50, h: 1 });
    d.send({ t: "h", n: 50, h: 2 });
    assert.ok((await c.next(type("fin"))).text.includes("anulada"));
    assert.ok((await d.next(type("fin"))).text.includes("anulada"));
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
  await duel(one.cookie, two);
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
