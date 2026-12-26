import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { origin, site } from "./site.mjs";

const PHONE = "Mozilla/5.0 (Linux; Android 14) Mobile";
const DAY = 86_400_000;
const dayOf = (time) => new Date(time - DAY / 8).toISOString().slice(0, 10);

test("Only the owner sees the numbers of the game", async (t) => {
  const { db, mf } = await site(t, { DOMINIOS_SUERTE: "calma" });
  const call = async (action, body, who, expected = 200) => {
    const res = await mf.dispatchFetch(`${origin}/api/dominios/${action}`, {
      body: JSON.stringify({ name: who?.name ?? "nobody", ...body }),
      headers: {
        "content-type": "application/json",
        cookie: who?.cookie ?? "",
        origin,
        "user-agent": who?.agent ?? "Mozilla/5.0 (X11; Linux)",
      },
      credentials: "omit",
      method: "POST",
    });
    const data = await res.json();
    assert.equal(res.status, expected, `${action} ${data.error ?? ""}`);
    return { ...data, cookie: res.headers.get("set-cookie")?.split(";")[0] };
  };
  const join = async (name, agent) => {
    const password = randomBytes(18).toString("hex");
    const { cookie } = await call("register", { name, password });
    const who = { agent, cookie, name, password };
    await call(
      "caudillo",
      {
        caudillo: {
          emblem: 1,
          faction: 2,
          first: "Ana",
          last: "Paz",
          portrait: 1,
          skill: 1,
          story: "",
        },
        caudilloRevision: 0,
      },
      who
    );
    return who;
  };
  // Visits are written after the answer.
  const until = async (query, want) => {
    for (let n = 0; n < 50; n++) {
      const row = await db.prepare(query).first();
      if (want(row)) {
        return row;
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.fail(query);
  };

  await call("session", {});
  await until("SELECT n FROM tally WHERE what='puerta'", (r) => r?.n === 1);

  const owner = await join("owner");
  const guest = await join("guest", PHONE);
  await call("metricas", {}, undefined, 401);
  await call("metricas", {}, guest, 404);
  await call("respaldo", {}, undefined, 401);
  await call("respaldo", {}, guest, 404);
  await db.exec(
    `INSERT INTO staff (user_id) SELECT id FROM "user" WHERE username='owner'`
  );
  assert.equal((await call("session", {}, guest)).staff, undefined);
  assert.equal((await call("session", {}, owner)).staff, true);

  // Looking is not playing, and asking twice in a minute is one minute.
  const order = (who, o) => call("mundo", { order: o }, who);
  await order(guest, { op: "estado" });
  await order(guest, { op: "estado" });
  await order(guest, { name: "Los Sauces", op: "fundacion", province: 5 });
  const seen = await until(
    `SELECT v.* FROM visit v JOIN "user" u ON u.id=v.user_id WHERE u.name='guest'`,
    (r) => r?.orders === 1
  );
  assert.deepEqual([seen.minutes, seen.mobile], [1, 1]);
  // A gap of two minutes inside a battle counts as two; an hour, as a new visit.
  for (const [gap, minutes] of [
    [2 * 60_000, 3],
    [3_600_000, 4],
  ]) {
    await db.exec(
      `UPDATE visit SET last=last-${gap} WHERE user_id='${seen.user_id}'`
    );
    await order(guest, { op: "estado" });
    await until(
      `SELECT minutes FROM visit WHERE user_id='${seen.user_id}'`,
      (r) => r.minutes === minutes
    );
  }

  const good = {
    cap: 60,
    fps: 59.5,
    low: 48,
    ping: 90,
    scene: "batalla",
    seconds: 200,
    work: 4.2,
  };
  await call(
    "pulso",
    {
      pulse: {
        errors: ["TypeError: x\n is not a function", "", 7],
        gpu: "Mali G57",
        scenes: [good, { ...good, fps: 22 }],
      },
    },
    guest
  );
  await call(
    "pulso",
    {
      pulse: {
        errors: "no",
        scenes: [
          { ...good, fps: "60" },
          { ...good, scene: "otra" },
        ],
      },
    },
    guest
  );
  await call("pulso", {}, guest);
  await call("pulso", {}, undefined, 401);

  // Somebody who arrived ten days ago and came back the next day.
  const born = Date.now() - 10 * DAY;
  await db
    .prepare(`UPDATE "user" SET "createdAt"=? WHERE name='guest'`)
    .bind(new Date(born).toISOString())
    .run();
  const insert = db.prepare(
    "INSERT INTO visit (day,user_id,first,last,minutes,orders,mobile) VALUES (?,?,1,1,5,1,0)"
  );
  await insert.bind(dayOf(born), seen.user_id).run();
  const before = await call("metricas", {}, owner);
  assert.deepEqual(before.back[0], { back: 0, n: 1 });
  await insert.bind(dayOf(born + DAY), seen.user_id).run();

  const m = await call("metricas", {}, owner);
  const copy = await call("respaldo", {}, owner);
  assert.equal(copy.tables.town.filter((r) => r.owner).length, m.world.towns);
  assert.ok(copy.tables.player.length && copy.at > 0);
  assert.deepEqual(m.back, [
    { back: 1, n: 1 },
    { back: 1, n: 1 },
  ]);
  const { accounts, day, leaders, month, online, week } = m.people;
  assert.deepEqual(
    { accounts, day, leaders, month, online, week },
    { accounts: 2, day: 2, leaders: 2, month: 2, online: 2, week: 2 }
  );
  assert.equal(m.people.today, 1);
  assert.equal(m.days.length, 3);
  assert.deepEqual(
    [m.days.at(-1).active, m.days.at(-1).fresh, m.days.at(-1).played],
    [2, 1, 1]
  );
  assert.deepEqual([m.world.rulers, m.world.towns], [1, 1]);
  assert.deepEqual(m.world.factions, [{ faction: 2, n: 1 }]);
  assert.ok(m.tallies.some((r) => r.what === "orden:fundacion" && r.n === 1));
  const [speed] = m.speed;
  assert.equal(m.speed.length, 1);
  assert.deepEqual([speed.name, speed.n, speed.slow], ["batalla:1", 2, 1]);
  assert.equal(m.machines[0].name, "Mali G57");
  assert.deepEqual(
    m.errors.map((e) => e.text),
    ["TypeError: x is not a function"]
  );
  assert.equal(m.latest[0].user_id, undefined);

  // Leaving takes the visits along.
  await call("delete", { password: guest.password }, guest);
  assert.equal(
    (
      await db
        .prepare("SELECT COUNT(*) AS n FROM visit WHERE user_id=?")
        .bind(seen.user_id)
        .first()
    ).n,
    0
  );
});
