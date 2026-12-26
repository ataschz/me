import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { listen, origin, site } from "./site.mjs";

// One hour of these worlds lasts 0.3 seconds and what comes next is known.
const HASTE = 12_000;
const MALON = /^Malón/;
const HOUR = 3_600_000 / HASTE;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sum = (list) => list.reduce((a, b) => a + b, 0);

/** A world with one settlement and a list of what will happen to it. */
async function settle(t, omens) {
  const { mf } = await site(
    t,
    { DOMINIOS_PRISA: String(HASTE), DOMINIOS_SUERTE: omens },
    9000
  );
  const blood = new WebAssembly.Instance(
    new WebAssembly.Module(await readFile("src/dominios.wasm"))
  ).exports;
  const rule = (op, a = 0, b = 0, c = 0, d = 0, e = 0) =>
    blood.rule(op, a, b, c, d, e);
  const post = async (action, body, cookie = "") => {
    const res = await mf.dispatchFetch(`${origin}/api/dominios/${action}`, {
      method: "POST",
      headers: { origin, "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
    return { data: await res.json(), res };
  };
  const name = "JuanaMonte";
  const password = randomBytes(18).toString("hex");
  const { res } = await post("register", { name, password });
  const cookie = res.headers.get("set-cookie").split(";")[0];
  const caudillo = {
    first: "Juana",
    last: "Monte",
    story: "",
    faction: 3,
    portrait: 1,
    emblem: 1,
    skill: 1,
  };
  await post("caudillo", { name, caudillo, caudilloRevision: 0 }, cookie);
  const ask = async (order, refused) => {
    const answer = await post("mundo", { name, order }, cookie);
    if (refused) {
      assert.equal(answer.res.status, 409, JSON.stringify(order));
      assert.ok(answer.data.error.includes(refused), answer.data.error);
    } else {
      assert.equal(answer.res.status, 200, answer.data.error);
    }
    return answer.data;
  };
  const wait = async (what, seconds = 14) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
      const state = await ask({ op: "estado" });
      if (what(state)) {
        return state;
      }
      await sleep(40);
    }
    assert.fail(`Waited too long for ${what}`);
  };
  const last = (state, kind) => state.reports.find((r) => r.kind === kind);

  const state = await ask({
    op: "fundacion",
    province: 23,
    name: "Los Sauces",
  });
  const leave = () => post("delete", { name, password }, cookie);
  return { ask, cookie, last, leave, mf, rule, state, wait };
}

const options = { concurrency: true };
test("Events on the compiled worker", options, async (t) => {
  await Promise.all([
    t.test("Smugglers and a drought", trades),
    t.test("Raids", raids),
  ]);
});

async function trades(t) {
  const world = await settle(t, "223");
  const { ask, last, leave, rule, wait } = world;
  let { state } = world;
  const [{ id: town }] = state.towns;
  assert.deepEqual(state.deals, []);
  await ask({ op: "tratar", town, play: true }, "ya se fueron");
  await ask({ op: "pozos", town }, "lluvia");
  await ask({ op: "parlamentar", town, march: 1 }, "tarde");

  // Smugglers bring what is missing and take what there is too much of.
  state = await wait((s) => s.deals.length);
  let [deal] = state.deals;
  assert.equal(last(state, "trato").place, "Los Sauces");
  assert.equal(rule(24, deal.x, deal.y), 1);
  const [give, given, wanted, asked] = deal.terms;
  assert.ok(given > asked && give !== wanted);
  const before = state.towns[0].res;
  state = await ask({ op: "tratar", town, play: true });
  assert.equal(state.deals.length, 0);
  const cap = rule(4, state.towns[0].levels[5]);
  assert.ok(state.towns[0].res[wanted] < before[wanted]);
  assert.ok(state.towns[0].res[give] >= Math.min(cap, before[give] + given));

  // The next ones lose their load to soldiers.
  state = await wait((s) => s.deals.length);
  [deal] = state.deals;
  const march = {
    op: "marchar",
    town,
    kind: "ataque",
    x: deal.x,
    y: deal.y,
    troops: state.towns[0].troops.slice(0, 3),
    hero: true,
  };
  await ask(march);
  state = await wait((s) => last(s, "batalla"));
  assert.equal(state.deals.length, 0);
  const fight = last(state, "batalla");
  assert.equal(fight.place, "Contrabandistas");
  assert.equal(fight.side, 0);
  assert.equal(fight.won, true);
  assert.deepEqual(fight.loot, new Array(4).fill(rule(17, deal.level)));
  state = await wait((s) => s.marches.length === 0);
  // Without the caudillo, who may have come back wounded.
  await ask({ ...march, troops: [1, 0, 0], hero: false }, "a quién atacar");

  // A drought halves the harvest until wells or rain.
  const wet = state.towns[0];
  state = await wait((s) => s.towns[0].dry, 14);
  const [parched] = state.towns;
  assert.equal(last(state, "sequia").province, 23);
  const eaten = sum(parched.troops.map((n, i) => n * rule(7, i + 2)));
  const usual =
    wet.rates[0] + sum(wet.troops.map((n, i) => n * rule(7, i + 2)));
  assert.equal(parched.rates[0] + eaten, Math.floor(usual * rule(37, 0)));
  assert.deepEqual((await ask({ op: "estado", mapa: true })).map.dry, [
    [23, parched.dry],
  ]);
  state = await ask({ op: "pozos", town });
  assert.equal(state.towns[0].wells, true);
  assert.equal(
    state.towns[0].rates[0] + eaten,
    Math.floor(usual * rule(37, 1))
  );
  await ask({ op: "pozos", town }, "ya están");
  state = await wait((s) => !s.towns[0].dry);
  assert.equal(last(state, "lluvia").province, 23);
  assert.equal(state.towns[0].wells, false);
  assert.equal(state.towns[0].rates[0] + eaten, usual);

  assert.equal((await leave()).res.status, 200);
}

async function raids(t) {
  const world = await settle(t, "111");
  const { ask, cookie, last, leave, mf, rule, wait } = world;
  let { state } = world;
  const [{ id: town }] = state.towns;

  // A raid turns around for rations and silver.
  state = await wait((s) => s.threats.length);
  let [threat] = state.threats;
  assert.match(threat.user, MALON);
  assert.equal(threat.size, null);
  assert.ok(threat.arrive - threat.depart === rule(40, 0) * HOUR);
  assert.equal(last(state, "malon").name, threat.user);
  assert.deepEqual(
    threat.price,
    [0, 1, 2, 3].map((r) => rule(35, sum(state.towns[0].levels), r))
  );
  state = await ask({ op: "parlamentar", town, march: threat.id });
  assert.equal(state.threats.length, 0);
  assert.equal(state.reports[0].kind, "pacto");
  await ask({ op: "parlamentar", town, march: threat.id }, "tarde");

  // Nobody answers the next one: strength and luck.
  state = await wait((s) => s.reports.some((r) => r.raid), 16);
  assert.equal(state.battles.length, 0);
  assert.equal(state.towns.length, 1);

  // The last one meets its caudillo in person.
  state = await wait((s) => s.threats.length);
  [threat] = state.threats;
  await ask({ op: "postura", march: threat.id, play: true });
  state = await wait((s) => s.battles.length);
  const [battle] = state.battles;
  assert.equal(battle.side, 1);
  assert.equal(battle.user, threat.user);
  const version = "0123456789abcdef";
  const seat = listen(
    await mf.dispatchFetch(
      `${origin}/api/dominios/batalla?${new URLSearchParams({ id: battle.id, version })}`,
      { headers: { upgrade: "websocket", origin, cookie } }
    ),
    60_000
  );
  const start = await seat.next((m) => m.t === "inicio");
  assert.equal(start.team, 1);
  assert.equal(start.sides[0].name, threat.user);
  assert.equal(start.sides[0].leader, null);
  assert.ok(sum(start.setup.slice(4, 7)) > 0);
  assert.equal(JSON.stringify(start).includes("~m"), false);
  seat.send({ t: "listo" });
  await seat.next((m) => m.t === "h");
  seat.close();
  state = await wait((s) => s.reports.filter((r) => r.raid).length > 1, 40);
  const fight = state.reports.find((r) => r.raid);
  assert.equal(fight.side, 1);
  assert.equal(fight.name, threat.user);
  if (fight.won) {
    assert.equal(fight.spoils[0], rule(36, sum(fight.sent), 0));
  } else {
    assert.equal(fight.conquered, false);
  }
  assert.equal((await leave()).res.status, 200);
}
