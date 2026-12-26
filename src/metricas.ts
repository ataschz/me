import type { D1Database } from "@cloudflare/workers-types";
import type { Bindings } from "./dominios";
import { dayOf, world } from "./mundo";

// Who plays, for how long and how well it runs. Everything stays in the
// database of the game. Visits belong to an account and go away with it. The
// samples of speed and the errors never say whose they are.

const MINUTE = 60_000;
/** A page asks the world for news every half a minute, or two in a battle. */
const STEP = 55_000;
const AWAY = 150_000;
const KEEP = 90;
const PHONE = /Mobi|Android|iPhone|iPad/i;
const IDLE = new Set(["estado", "leer"]);
const ORDER = /^[a-z]{3,12}$/;

const daysAgo = (now: number, n: number) => dayOf(now - n * 1440 * MINUTE);

const count = (db: D1Database, day: string, what: string) =>
  db
    .prepare(
      "INSERT INTO tally (day,what,n) VALUES (?,?,1) ON CONFLICT(day,what) DO UPDATE SET n=n+1"
    )
    .bind(day, what);

/** Somebody opened the page without a session. */
export async function knock(db: D1Database) {
  await count(db, dayOf(Date.now()), "puerta").run();
}

/** Writes at most once a minute, unless there is an order to count. */
export async function touch(
  db: D1Database,
  user: string,
  agent: string | null,
  op?: unknown
) {
  const now = Date.now();
  const day = dayOf(now);
  const order =
    typeof op === "string" && ORDER.test(op) && !IDLE.has(op) ? op : "";
  const visit = db
    .prepare(
      `INSERT INTO visit (day,user_id,first,last,minutes,orders,mobile) VALUES (?1,?2,?3,?3,1,?4,?5)
       ON CONFLICT(day,user_id) DO UPDATE SET
         minutes=minutes+CASE WHEN ?3-last<${STEP} THEN 0 WHEN ?3-last<=${AWAY} THEN CAST(ROUND((?3-last)/60000.0) AS INTEGER) ELSE 1 END,
         last=CASE WHEN ?3-last<${STEP} THEN last ELSE ?3 END,
         orders=orders+?4,
         mobile=?5
       WHERE ?3-last>=${STEP} OR ?4>0`
    )
    .bind(day, user, now, order ? 1 : 0, PHONE.test(agent ?? "") ? 1 : 0);
  await db.batch(order ? [visit, count(db, day, `orden:${order}`)] : [visit]);
}

export interface Pulse {
  errors?: unknown;
  gpu?: unknown;
  scenes?: unknown;
}
const SCENES = new Set(["pueblo", "batalla"]);
const within = (value: unknown, low: number, high: number): value is number =>
  typeof value === "number" && value >= low && value <= high;
const line = (value: unknown, length: number) =>
  typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, length)
    : "";

/** What a browser says about its own speed. Nothing here names the player. */
export async function pulse(
  db: D1Database,
  data: Pulse | undefined,
  agent: string | null
) {
  const now = Date.now();
  const day = dayOf(now);
  const mobile = PHONE.test(agent ?? "") ? 1 : 0;
  const gpu = line(data?.gpu, 80) || "sin datos";
  const scenes = Array.isArray(data?.scenes) ? data.scenes.slice(0, 2) : [];
  const errors = Array.isArray(data?.errors) ? data.errors.slice(0, 5) : [];
  const writes = scenes
    .filter(
      (s) =>
        s &&
        SCENES.has(s.scene) &&
        within(s.seconds, 5, 3600) &&
        within(s.fps, 0, 400) &&
        within(s.low, 0, 400) &&
        within(s.cap, 1, 400) &&
        within(s.work, 0, 10_000) &&
        within(s.ping, 0, 60_000)
    )
    .map((s) =>
      db
        .prepare(
          "INSERT INTO pace (day,scene,mobile,gpu,seconds,fps,low,cap,work,ping) VALUES (?,?,?,?,?,?,?,?,?,?)"
        )
        .bind(
          day,
          s.scene,
          mobile,
          gpu,
          Math.round(s.seconds),
          s.fps,
          s.low,
          Math.round(s.cap),
          s.work,
          Math.round(s.ping)
        )
    );
  for (const error of errors) {
    const text = line(error, 200);
    if (text) {
      writes.push(
        db
          .prepare(
            "INSERT INTO fault (day,text,n,last) VALUES (?1,?2,1,?3) ON CONFLICT(day,text) DO UPDATE SET n=n+1, last=?3"
          )
          .bind(day, text, now)
      );
    }
  }
  if (writes.length) {
    await db.batch(writes);
  }
}

export async function isStaff(db: D1Database, user: string) {
  return Boolean(
    await db
      .prepare("SELECT 1 AS yes FROM staff WHERE user_id=?")
      .bind(user)
      .first()
  );
}

const CREATED = `date("createdAt",'-3 hours')`;

/** Of those who arrived, how many came back between two days later. */
const returned = (db: D1Database, last: number, today: string) =>
  db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(EXISTS(
         SELECT 1 FROM visit WHERE user_id=u.id AND day>u.born AND day<=date(u.born,'+${last} days')
       )),0) AS back
       FROM (SELECT id, ${CREATED} AS born FROM "user") u
       WHERE u.born>=(SELECT MIN(day) FROM visit) AND date(u.born,'+${last} days')<?`
    )
    .bind(today);

interface Sample {
  cap: number;
  fps: number;
  gpu: string;
  low: number;
  mobile: number;
  ping: number;
  scene: string;
  seconds: number;
  work: number;
}
function middle(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}
function summary(samples: Sample[]) {
  return {
    cap: middle(samples.map((s) => s.cap)),
    fps: middle(samples.map((s) => s.fps)),
    low: middle(samples.map((s) => s.low)),
    n: samples.length,
    ping: middle(samples.map((s) => s.ping)),
    // Below four fifths of what they should reach.
    slow: samples.filter((s) => s.fps < s.cap * 0.8).length,
    work: middle(samples.map((s) => s.work)),
  };
}
function group<K extends string>(samples: Sample[], key: (s: Sample) => K) {
  const groups = new Map<K, Sample[]>();
  for (const s of samples) {
    groups.set(key(s), [...(groups.get(key(s)) ?? []), s]);
  }
  return [...groups].map(([name, list]) => ({ name, ...summary(list) }));
}

/** Everything the owner of the game sees in the panel. */
export async function metrics(env: Bindings) {
  const db = env.DOMINIOS_DB;
  const now = Date.now();
  const today = dayOf(now);
  const month = daysAgo(now, 29);
  const week = daysAgo(now, 6);
  const old = daysAgo(now, KEEP);
  const [people, reach, days, born, back1, back7, latest, tallies, paces, bad] =
    await db.batch<Record<string, never>>([
      db
        .prepare(
          `SELECT COUNT(*) AS accounts, COALESCE(SUM(${CREATED}=?),0) AS today, COUNT(p.caudillo) AS leaders
           FROM "user" u LEFT JOIN player p ON p.user_id=u.id`
        )
        .bind(today),
      db
        .prepare(
          `SELECT COUNT(DISTINCT CASE WHEN last>?1 THEN user_id END) AS online,
             COUNT(DISTINCT CASE WHEN day=?2 THEN user_id END) AS day,
             COUNT(DISTINCT CASE WHEN day>=?3 THEN user_id END) AS week,
             COUNT(DISTINCT user_id) AS month,
             (SELECT MIN(day) FROM visit) AS since
           FROM visit WHERE day>=?4`
        )
        .bind(now - 3 * MINUTE, today, week, month),
      db
        .prepare(
          `SELECT v.day, COUNT(*) AS active, SUM(v.day=${CREATED}) AS fresh, SUM(v.minutes) AS minutes, SUM(v.orders>0) AS played, SUM(v.mobile) AS mobile
           FROM visit v JOIN "user" u ON u.id=v.user_id WHERE v.day>=? GROUP BY v.day ORDER BY v.day`
        )
        .bind(month),
      db
        .prepare(
          `SELECT ${CREATED} AS day, COUNT(*) AS n FROM "user" WHERE ${CREATED}>=? GROUP BY 1`
        )
        .bind(month),
      returned(db, 1, today),
      returned(db, 7, today),
      db
        .prepare(
          `SELECT u.name, MAX(v.last) AS last, SUM(v.minutes) AS minutes, COUNT(*) AS days, SUM(v.orders) AS orders
           FROM visit v JOIN "user" u ON u.id=v.user_id WHERE v.day>=? GROUP BY v.user_id ORDER BY last DESC LIMIT 12`
        )
        .bind(week),
      db
        .prepare(
          "SELECT what, SUM(n) AS n FROM tally WHERE day>=? GROUP BY what ORDER BY n DESC"
        )
        .bind(week),
      db
        .prepare(
          "SELECT scene,mobile,gpu,seconds,fps,low,cap,work,ping FROM pace WHERE day>=? ORDER BY rowid DESC LIMIT 4000"
        )
        .bind(week),
      db
        .prepare(
          "SELECT text, SUM(n) AS n, MAX(last) AS last FROM fault WHERE day>=? GROUP BY text ORDER BY last DESC LIMIT 8"
        )
        .bind(week),
      db.prepare("DELETE FROM pace WHERE day<?").bind(old),
      db.prepare("DELETE FROM fault WHERE day<?").bind(old),
    ]);
  const samples = paces.results as unknown as Sample[];
  return {
    now,
    today,
    month,
    people: { ...people.results[0], ...reach.results[0] },
    days: days.results,
    born: born.results,
    back: [back1.results[0], back7.results[0]],
    latest: latest.results,
    tallies: tallies.results,
    speed: group(samples, (s) => `${s.scene}:${s.mobile}`),
    machines: group(samples, (s) => s.gpu)
      .filter((g) => g.slow > 0)
      .sort((a, b) => b.slow - a.slow)
      .slice(0, 5),
    errors: bad.results,
    world: await world<object>(env, "censo", { since: week }),
  };
}
