import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { listen, origin, site } from "./site.mjs";

// One hour of this world lasts under a second.
const HASTE = 6000;
const version = "0123456789abcdef";
const SOON = /alcanzan|dos obras|llena|lugar|en nivel/;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sum = (list) => list.reduce((a, b) => a + b, 0);

test("The world of Caudillos on the compiled worker", async (t) => {
  const { mf } = await site(
    t,
    { DOMINIOS_PRISA: String(HASTE), DOMINIOS_SUERTE: "calma" },
    5000
  );
  const blood = new WebAssembly.Instance(
    new WebAssembly.Module(await readFile("src/dominios.wasm"))
  ).exports;
  const rule = (op, a = 0, b = 0, c = 0, d = 0, e = 0) =>
    blood.rule(op, a, b, c, d, e);

  async function post(action, body, cookie = "") {
    const res = await mf.dispatchFetch(`${origin}/api/dominios/${action}`, {
      method: "POST",
      headers: { origin, "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
    return { data: await res.json(), res };
  }
  async function join(name, faction) {
    const password = randomBytes(18).toString("hex");
    const { res } = await post("register", { name, password });
    const cookie = res.headers.get("set-cookie").split(";")[0];
    const caudillo = {
      first: "Juana",
      last: "Azurduy",
      story: "",
      faction,
      portrait: 1,
      emblem: 1,
      skill: 1,
    };
    const lead = (change, caudilloRevision) =>
      post(
        "caudillo",
        { name, caudillo: { ...caudillo, ...change }, caudilloRevision },
        cookie
      );
    const early = await post(
      "mundo",
      { name, order: { op: "estado" } },
      cookie
    );
    assert.equal(early.res.status, 400);
    await lead({}, 0);
    const ask = async (order, refused) => {
      const { data, res: answer } = await post(
        "mundo",
        { name, order },
        cookie
      );
      if (refused) {
        assert.equal(answer.status, 409, JSON.stringify(order));
        assert.ok(data.error.includes(refused), data.error);
      } else {
        assert.equal(
          answer.status,
          200,
          `${JSON.stringify(order)} ${data.error}`
        );
      }
      return data;
    };
    /** Repeats the state until something shows up. */
    const wait = async (what, seconds = 20) => {
      for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
        const state = await ask({ op: "estado" });
        const found = what(state);
        if (found) {
          return found;
        }
        await sleep(60);
      }
      assert.fail(`${name} waited too long for ${what}`);
    };
    const enter = async (id) =>
      listen(
        await mf.dispatchFetch(
          `${origin}/api/dominios/batalla?${new URLSearchParams({ id, version })}`,
          {
            headers: {
              upgrade: "websocket",
              origin,
              cookie,
              "cf-connecting-ip": "192.0.2.7",
            },
          }
        ),
        60_000
      );
    const leave = () => post("delete", { name, password }, cookie);
    return { ask, enter, lead, leave, name, wait };
  }

  /** Orders something as soon as the settlement can pay for it. */
  async function when(who, order) {
    for (let n = 0; n < 600; n++) {
      try {
        return await who.ask(order);
      } catch (cause) {
        if (!SOON.test(cause.message)) {
          throw cause;
        }
        await sleep(60);
      }
    }
    assert.fail(`${who.name} never could ${JSON.stringify(order)}`);
  }
  async function raise(who, town, plan) {
    for (const what of plan) {
      await when(who, { op: "construir", town, what });
    }
    await who.wait((s) => {
      const { jobs } = s.towns.find((x) => x.id === town);
      return !jobs.some((j) => j.kind === "obra");
    });
  }
  /** Nearest camp of outlaws of some level. */
  function camp(from, level) {
    let best;
    for (let y = 0; y < rule(23, 1); y++) {
      for (let x = 0; x < rule(23, 0); x++) {
        const far = Math.hypot(x - from.x, y - from.y);
        if (rule(15, x, y) === level && (!best || far < best.far)) {
          best = { far, x, y };
        }
      }
    }
    return best;
  }

  const ana = await join("AnaDelMonte", 4);
  const blas = await join("BlasPardo", 1);

  // Founding.
  let state = await ana.ask({ op: "estado", mapa: true });
  assert.equal(state.towns.length, 0);
  assert.equal(state.map.towns.length, 36);
  assert.ok(state.map.towns.every((x) => x[3] && x[4] === -1));
  await ana.ask({ op: "fundacion", province: 24, name: "Prueba" }, "provincia");
  await ana.ask({ op: "fundacion", province: 5, name: "<b>" }, "letras");
  state = await ana.ask({ op: "fundacion", province: 3, name: "Villa Ana" });
  let [town] = state.towns;
  assert.equal(rule(13, town.x, town.y) % 32, 3);
  assert.equal(state.hero.home, town.id);
  assert.equal(state.reports[0].kind, "llegada");
  assert.deepEqual(town.troops, [6, 2, 0, 0]);
  assert.ok(state.shield > state.now);
  await ana.ask({ op: "fundacion", province: 3, name: "Otra" }, "Ya tenés");
  assert.equal((await ana.lead({ faction: 0 }, 1)).res.status, 409);
  assert.equal((await ana.lead({ skill: 2 }, 1)).res.status, 200);

  // Newcomers are safe for a while. Checked at once: here it lasts seconds.
  state = await blas.ask({ op: "fundacion", province: 3, name: "Villa Blas" });
  const t2 = state.towns[0].id;
  await blas.ask(
    {
      op: "marchar",
      town: t2,
      kind: "ataque",
      ...{ x: town.x, y: town.y },
      troops: [1, 0, 0],
      hero: false,
    },
    "protección"
  );

  // Building and training take time and resources.
  const t1 = town.id;
  await ana.ask({ op: "construir", town: t1, what: 7 }, "nivel 2");
  await blas.ask({ op: "construir", town: t1, what: 1 }, "no es tuyo");
  await ana.ask(
    { op: "entrenar", town: t1, what: 2, count: 1 },
    "cuartel en nivel 1"
  );
  state = await ana.ask({ op: "construir", town: t1, what: 0 });
  assert.equal(state.towns[0].jobs.length, 1);
  assert.ok(state.towns[0].res[2] < 600);
  await raise(ana, t1, [2, 3, 7, 6, 1, 3, 4, 5, 1, 3, 1, 0, 9]);
  await when(ana, { op: "cambiar", town: t1, give: 1, take: 0, amount: 100 });
  await when(ana, { op: "entrenar", town: t1, what: 2, count: 2 });
  town = (await ana.wait((s) => s.towns[0].troops[0] >= 8 && s)).towns[0];
  assert.equal(town.troops[0], 8);

  // A camp of outlaws, left to the lieutenant.
  const near = camp(town, 1);
  // Nobody asks to lead it, so it is settled as soon as they arrive.
  await ana.ask(
    {
      op: "marchar",
      town: t1,
      kind: "ataque",
      ...{ x: near.x, y: near.y },
      troops: [9, 0, 0],
    },
    "tantas tropas"
  );
  const attack = (x, y, troops, hero) => ({
    op: "marchar",
    town: t1,
    kind: "ataque",
    x,
    y,
    troops,
    hero,
  });
  state = await ana.ask(attack(near.x, near.y, [8, 0, 0], true));
  assert.equal(state.marches.length, 1);
  assert.equal(state.towns[0].troops[0], 0);
  assert.equal(state.hero.home, 0);
  state = await ana.wait((s) => s.reports[0].kind === "batalla" && s);
  assert.equal(state.battles.length, 0);
  const [report] = state.reports;
  assert.equal(report.kind, "batalla");
  assert.equal(report.won, true);
  assert.deepEqual(report.foeLeft, [0, 0, 0]);
  assert.deepEqual(report.loot, new Array(4).fill(rule(17, 1)));
  const seen = await ana.ask({ op: "estado", mapa: true });
  assert.deepEqual(seen.map.cleared, [[near.x, near.y]]);
  const survivors = sum(report.left);
  assert.ok(survivors > 0 && survivors <= 8);
  state = await ana.wait((s) => s.marches.length === 0 && s);
  assert.deepEqual(state.towns[0].troops, [survivors, 2, 0, 0]);
  assert.equal(state.hero.home, t1);

  // The same faction commands the city from now on.
  await raise(ana, t1, [6, 1, 3, 1]);
  await when(ana, { op: "entrenar", town: t1, what: 2, count: 8 });
  await when(ana, {
    op: "entrenar",
    town: t1,
    what: 2,
    count: 24 - survivors - 8,
  });
  await ana.wait((s) => s.towns[0].troops[0] >= 24, 40);
  const [cx, cy] = [rule(22, 3, 0), rule(22, 3, 1)];
  await ana.ask({ ...attack(cx, cy, [24, 0, 0], true), play: true });
  let battle = await ana.wait((s) => s.battles[0]);
  assert.equal(battle.place, "Paraná");

  // Leading in person: the browser follows, the room decides.
  const seat = await ana.enter(battle.id);
  const start = await seat.next((m) => m.t === "inicio");
  assert.equal(start.team, 0);
  assert.deepEqual(start.setup.slice(4, 7), [24, 0, 0]);
  assert.equal(start.setup[13], 1);
  seat.send({ t: "listo" });
  const first = await seat.next((m) => Array.isArray(m) && m[1]);
  assert.deepEqual(first[1][0], [0, [8, [], 0, 0, 0, 0]]);
  await ana.ask({ op: "postura", battle: battle.id, play: false }, "ya empezó");
  seat.send({ t: "o", c: [8, [], 0, 0, 0, 0] });
  seat.send({ t: "o", c: [1, [40], 0, 1, 5, 5] });
  const mine = await seat.next((m) => Array.isArray(m) && m[1]);
  assert.deepEqual(mine[1], [[0, [1, [40], 0, 1, 5, 5]]]);
  assert.equal((await seat.next((m) => m.t === "h")).n, 50);
  // Walking away hands the troops to the lieutenant, who finishes the job.
  seat.close();
  state = await ana.wait((s) => s.reports[0].place === "Paraná" && s, 40);
  assert.equal(state.reports[0].won, true);
  assert.equal(state.reports[0].conquered, true);
  assert.equal(state.towns.length, 2);
  const city = state.towns.find((x) => x.city);
  assert.equal(city.troops[0], state.reports[0].left[0] + rule(31, 3, 2));
  const gift = rule(27, 3);
  assert.equal(state.boosts[gift], rule(29, rule(28, 3)));
  const chart = (await blas.ask({ op: "estado", mapa: true })).map.towns;
  assert.equal(chart.find((x) => x[3] === 3)[4], 4);

  // Trade and reinforcements between settlements of the same leader.
  await ana.ask({ op: "enviar", town: t1, to: city.id, goods: [50, 0, 0, 0] });
  const back = {
    ...attack(town.x, town.y, [1, 0, 0], false),
    kind: "refuerzo",
    town: city.id,
  };
  await ana.ask(back);
  await ana.wait((s) => s.marches.length === 0 && s);

  // Another person comes for the city.
  await blas.ask({ ...attack(cx, cy, [1, 0, 0], true), town: t2 });
  const threat = await ana.wait((s) => s.threats[0]);
  assert.equal(threat.user, blas.name);
  assert.equal(threat.play, false);
  // The one who is attacked wants to be there. The attacker did not ask.
  await ana.ask({ op: "postura", march: threat.id, play: true });
  battle = await blas.wait((s) => s.battles[0]);
  const [red, blue] = [await blas.enter(battle.id), await ana.enter(battle.id)];
  const plans = [
    await red.next((m) => m.t === "inicio"),
    await blue.next((m) => m.t === "inicio"),
  ];
  assert.deepEqual(plans[0].setup, plans[1].setup);
  assert.deepEqual([plans[0].team, plans[1].team], [0, 1]);
  assert.equal(JSON.stringify(plans).includes('id":"usr'), false);
  red.send({ t: "listo" });
  blue.send({ t: "listo" });
  await blue.next((m) => m.t === "h");
  red.send({ t: "o", c: [7, [], 0, 0, 0, 0] });
  await blue.next((m) => m.t === "parte");
  const [won, lost] = [
    await ana.ask({ op: "estado" }),
    await blas.ask({ op: "estado" }),
  ];
  assert.equal(won.reports[0].won, true);
  assert.equal(lost.reports[0].won, false);
  assert.equal(won.towns.length, 2);
  // Attacking somebody ends the protection of beginners.
  assert.ok(lost.shield <= lost.now);

  // An account that leaves frees its cities.
  assert.equal((await ana.leave()).res.status, 200);
  const free = (await blas.ask({ op: "estado", mapa: true })).map.towns;
  assert.equal(free.length, 37);
  assert.equal(free.find((x) => x[3] === 3)[4], -1);
  assert.equal((await blas.leave()).res.status, 200);
});
