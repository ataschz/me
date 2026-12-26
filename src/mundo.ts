import type {
  DurableObjectState,
  SqlStorage,
  SqlStorageValue,
} from "@cloudflare/workers-types";
import type { Fight, Side } from "./batalla";
import type { Bindings } from "./dominios";
import { type Outcome, reckon, rule, type Troops } from "./motor";

// The shared world. One object keeps every settlement, march and battle, and
// wakes up only when something is due. All amounts come from the Blood rules.
const NAME = "virreinato-1";
const HOUR = 3_600_000;
const SHIELD = 72 * HOUR;
const WOUND = 6 * HOUR;
const BAND_BACK = 8 * HOUR;
const MILITIA_BACK = 12 * HOUR;
/** How long an army waits for whoever wanted to lead it. */
const WAIT = 2 * HOUR;
const FIGHT_LIMIT = 13 * 60_000;
/** Nothing happens to somebody who has not come back for this long. */
const ASLEEP = 10 * 24 * HOUR;
// What fate brings, by rule 39. A 2 is smugglers, who also fill in for the rest.
const RAID = 1;
const DROUGHT = 3;
/** Spans of rule 40. */
const [WARNING, STAY, DRY, REST, WHIM, FIRST] = [0, 1, 2, 3, 4, 5];
const CHACO = 30;
const CITIES = 36;
const EMPIRE = 24;
const TOP = 10;
const HOME = 0;
const STORE = 5;
const HOUSES = 6;
const BARRACKS = 7;
const TOWER = 8;
const SHOP = 9;
const FARM = 1;
const CART = 5;
const DRILL = 4;
const ROADS = 5;

type Army = [number, number, number, number];
type Goods = [number, number, number, number];
type Row = Record<string, SqlStorageValue>;
interface Leader {
  emblem: number;
  faction: number;
  first: string;
  last: string;
  portrait: number;
  skill: number;
}
export interface Seat {
  caudillo: Leader;
  id: string;
  user: string;
}
interface Player {
  healed: number;
  home: number;
  id: string;
  leader: Leader;
  shield: number;
  user: string;
}
interface Town {
  at: number;
  city: number;
  id: number;
  levels: number[];
  name: string;
  owner: string | null;
  res: Goods;
  rest: number;
  troops: Army;
  x: number;
  y: number;
}
/** Who arrives with a caudillo to found the first settlement. */
const BAND: Army = [6, 2, 0, 0];
type Errand = "ataque" | "comercio" | "fundar" | "refuerzo" | "vuelta";
interface March {
  arrive: number;
  depart: number;
  foeplay: number;
  fx: number;
  fy: number;
  hero: number;
  id: number;
  kind: Errand;
  loot: Goods;
  name: string;
  origin: number;
  owner: string;
  play: number;
  troops: Army;
  x: number;
  y: number;
}
interface Battle {
  foe: Troops;
  foehero: number;
  foeowner: string | null;
  foeplay: number;
  hero: number;
  id: string;
  origin: number;
  owner: string;
  play: number;
  since: number;
  town: number;
  troops: Army;
  until: number;
  x: number;
  y: number;
}
/** Something that lasts a while: smugglers, a drought or the wells against it. */
interface Happening {
  id: number;
  kind: "pozos" | "sequia" | "trato";
  level: number;
  owner: string;
  province: number;
  since: number;
  terms: Goods;
  town: number;
  until: number;
  x: number;
  y: number;
}
interface Job {
  done: number;
  each: number;
  id: number;
  kind: "obra" | "tropa";
  qty: number;
  start: number;
  town: number;
  what: number;
}

/** A refusal the player can read. */
export class Refusal extends Error {}
const refuse = (text: string): never => {
  throw new Refusal(text);
};

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
const add = <T extends number[]>(a: T, b: number[]) =>
  a.map((v, i) => v + (b[i] ?? 0)) as T;
const natural = (n: unknown, max: number): n is number =>
  Number.isInteger(n) && (n as number) >= 0 && (n as number) <= max;
const naturals = (list: unknown, length: number, max: number) =>
  Array.isArray(list) &&
  list.length === length &&
  list.every((n) => natural(n, max));
const cost = (building: number, level: number): Goods => [
  rule(1, building, level, 0),
  rule(1, building, level, 1),
  rule(1, building, level, 2),
  rule(1, building, level, 3),
];
const province = (x: number, y: number) => rule(13, x, y) % 32;
/** Raids and smugglers have no account. They sign with a mark no id carries. */
const raiders = (from: number) => `~m${from}`;
const smugglers = (level: number) => `~c${level}`;
const outsider = (id: string | null) => (id?.startsWith("~") ? id : undefined);
function alias(id: string | null) {
  if (id === raiders(CHACO)) {
    return "Malón del Chaco";
  }
  if (id === raiders(CHACO + 1)) {
    return "Malón de Tierra Adentro";
  }
  return id?.startsWith("~c") ? "Contrabandistas" : "Bandoleros";
}
const TOWN_NAME = /^\p{L}[\p{L}\p{M}\d '’.-]{1,23}$/u;
function readName(value: unknown) {
  const name = typeof value === "string" ? value.trim().normalize("NFC") : "";
  return TOWN_NAME.test(name)
    ? name
    : refuse("Usá de 2 a 24 letras para el nombre.");
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS player (id TEXT PRIMARY KEY, user TEXT NOT NULL, leader TEXT NOT NULL, shield INTEGER NOT NULL, home INTEGER NOT NULL, healed INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS town (id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT, name TEXT NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL, city INTEGER NOT NULL, levels TEXT NOT NULL, res TEXT NOT NULL, at INTEGER NOT NULL, troops TEXT NOT NULL, rest INTEGER NOT NULL, UNIQUE (x, y));
CREATE INDEX IF NOT EXISTS town_owner ON town (owner);
CREATE TABLE IF NOT EXISTS job (id INTEGER PRIMARY KEY AUTOINCREMENT, town INTEGER NOT NULL, kind TEXT NOT NULL, what INTEGER NOT NULL, qty INTEGER NOT NULL, start INTEGER NOT NULL, each INTEGER NOT NULL, done INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS job_done ON job (done);
CREATE TABLE IF NOT EXISTS march (id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, kind TEXT NOT NULL, origin INTEGER NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL, fx INTEGER NOT NULL, fy INTEGER NOT NULL, troops TEXT NOT NULL, hero INTEGER NOT NULL, loot TEXT NOT NULL, name TEXT NOT NULL, play INTEGER NOT NULL, foeplay INTEGER NOT NULL DEFAULT 0, depart INTEGER NOT NULL, arrive INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS march_arrive ON march (arrive);
CREATE INDEX IF NOT EXISTS march_owner ON march (owner);
CREATE INDEX IF NOT EXISTS march_place ON march (x, y);
CREATE INDEX IF NOT EXISTS march_origin ON march (origin);
CREATE INDEX IF NOT EXISTS job_town ON job (town);
CREATE TABLE IF NOT EXISTS battle (id TEXT PRIMARY KEY, owner TEXT NOT NULL, origin INTEGER NOT NULL, town INTEGER NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL, troops TEXT NOT NULL, hero INTEGER NOT NULL, foeowner TEXT, foe TEXT NOT NULL, foehero INTEGER NOT NULL, play INTEGER NOT NULL, foeplay INTEGER NOT NULL, until INTEGER NOT NULL, since INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS band (x INTEGER NOT NULL, y INTEGER NOT NULL, until INTEGER NOT NULL, PRIMARY KEY (x, y));
CREATE TABLE IF NOT EXISTS report (id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, seen INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS report_owner ON report (owner, id);
CREATE TABLE IF NOT EXISTS fate (owner TEXT PRIMARY KEY, at INTEGER NOT NULL, seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS happening (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, owner TEXT NOT NULL, town INTEGER NOT NULL, province INTEGER NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL, level INTEGER NOT NULL, terms TEXT NOT NULL, since INTEGER NOT NULL, until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS annal (day TEXT NOT NULL, what TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, what));
`;
export const CITY_NAMES = [
  "Buenos Aires",
  "Santa Fe",
  "Paraná",
  "Corrientes",
  "Córdoba",
  "Santiago del Estero",
  "San Miguel de Tucumán",
  "Salta",
  "Catamarca",
  "La Rioja",
  "San Juan",
  "Mendoza",
  "San Luis",
  "Montevideo",
  "Asunción",
  "La Paz",
  "Cochabamba",
  "Chuquisaca",
  "Potosí",
  "Santa Cruz",
  "La Serena",
  "Santiago de Chile",
  "Concepción",
  "Porto Alegre",
  "São Paulo",
  "Cuiabá",
  "Jujuy",
  "Tarija",
  "Oruro",
  "Colonia del Sacramento",
  "Valparaíso",
  "Concepción del Uruguay",
  "Río Cuarto",
  "Villa Rica",
  "Copiapó",
  "Rio Grande",
];

/** The day in Argentina, which does not change its clocks. */
export const dayOf = (time: number) =>
  new Date(time - 3 * HOUR).toISOString().slice(0, 10);

/** Asks the world for something from another part of the site. */
export async function world<T>(
  env: Bindings,
  action: string,
  body: unknown
): Promise<T> {
  const worlds = env.DOMINIOS_MUNDO;
  const response = await worlds
    .get(worlds.idFromName(NAME))
    .fetch(`https://mundo/${action}`, {
      body: JSON.stringify(body),
      method: "POST",
    });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Refusal(data.error ?? "El mundo no respondió.");
  }
  return data;
}

export class Mundo {
  private readonly ctx: DurableObjectState;
  private readonly sql: SqlStorage;
  /** What each faction gains from its cities, until one changes hands. */
  private readonly gains = new Map<string, number>();
  private picture: { at: number; data: unknown } | undefined;
  /** Test worlds may run faster. */
  private readonly haste: number;
  /** Test worlds may know what comes next. */
  private readonly omens: number[];
  private readonly calm: boolean;

  constructor(ctx: DurableObjectState, env: Bindings) {
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.haste = Number(env.DOMINIOS_PRISA) || 1;
    this.calm = env.DOMINIOS_SUERTE === "calma";
    this.omens = [...(env.DOMINIOS_SUERTE ?? "")].map(Number).filter(Boolean);
    this.sql.exec(SCHEMA);
    this.seed();
  }

  async fetch(request: Request): Promise<Response> {
    const action = new URL(request.url).pathname.slice(1);
    const body = await request.json();
    try {
      const now = Date.now();
      // Either everything an order does is stored, or nothing is.
      this.ctx.storage.transactionSync(() => this.run(now));
      const result = this.ctx.storage.transactionSync(() =>
        this.answer(action, body as never, now)
      );
      return Response.json(result ?? {});
    } catch (cause) {
      if (cause instanceof Refusal) {
        return Response.json({ error: cause.message }, { status: 409 });
      }
      throw cause;
    } finally {
      await this.wake();
    }
  }

  async alarm() {
    this.ctx.storage.transactionSync(() => this.run(Date.now()));
    await this.wake();
  }

  private answer(
    action: string,
    body: {
      id: string;
      order: Record<string, unknown>;
      outcome: Outcome;
      seat: Seat;
      since: string;
    },
    now: number
  ) {
    switch (action) {
      case "orden":
        this.greet(body.seat);
        return this.obey(body.seat, body.order, now);
      case "entrar":
        return this.enter(body.seat, body.id, now);
      case "resultado":
        return this.settleBattle(body.id, body.outcome, now, true);
      case "faccion":
        return {
          faction: this.townsOf(body.id).length
            ? this.player(body.id)?.leader.faction
            : null,
        };
      case "censo":
        return this.census(body.since, now);
      case "respaldo":
        return this.copy(now);
      case "olvidar":
        return this.forget(body.id, now);
      default:
        return refuse("Orden desconocida.");
    }
  }

  // Storage -------------------------------------------------------------------

  private rows<T>(query: string, ...values: SqlStorageValue[]): T[] {
    return this.sql
      .exec<Row>(query, ...values)
      .toArray()
      .map((row) => {
        for (const field of [
          "levels",
          "res",
          "troops",
          "loot",
          "foe",
          "leader",
          "terms",
        ]) {
          if (typeof row[field] === "string") {
            row[field] = JSON.parse(row[field]);
          }
        }
        return row as T;
      });
  }

  private player(id: string | null): Player | undefined {
    return id
      ? this.rows<Player>("SELECT * FROM player WHERE id=?", id)[0]
      : undefined;
  }

  private town(id: number): Town | undefined {
    return this.rows<Town>("SELECT * FROM town WHERE id=?", id)[0];
  }

  private townAt(x: number, y: number): Town | undefined {
    return this.rows<Town>("SELECT * FROM town WHERE x=? AND y=?", x, y)[0];
  }

  private townsOf(owner: string): Town[] {
    return this.rows<Town>(
      "SELECT * FROM town WHERE owner=? ORDER BY id",
      owner
    );
  }

  private store(town: Town) {
    this.sql.exec(
      "UPDATE town SET owner=?, name=?, levels=?, res=?, at=?, troops=?, rest=? WHERE id=?",
      town.owner,
      town.name,
      JSON.stringify(town.levels),
      JSON.stringify(town.res),
      town.at,
      JSON.stringify(town.troops),
      town.rest,
      town.id
    );
  }

  private storeHero({ healed, home, id, shield }: Player) {
    this.sql.exec(
      "UPDATE player SET home=?, healed=?, shield=? WHERE id=?",
      home,
      healed,
      shield,
      id
    );
  }

  /** The cities of the conquest, without a caudillo until someone claims them. */
  private seed() {
    const known = new Set(
      this.rows<{ city: number }>("SELECT city FROM town WHERE city>0").map(
        (t) => t.city
      )
    );
    for (let city = 1; city <= CITIES; city++) {
      if (known.has(city)) {
        continue;
      }
      const w = rule(28, city);
      this.sql.exec(
        "INSERT INTO town (owner,name,x,y,city,levels,res,at,troops,rest) VALUES (NULL,?,?,?,?,?,?,?,?,0)",
        CITY_NAMES[city - 1],
        rule(22, city, 0),
        rule(22, city, 1),
        city,
        JSON.stringify([w + 3, w, w, w, w, w + 2, w + 3, w + 1, 2 * w - 2, w]),
        JSON.stringify(this.coffers(city)),
        Date.now(),
        JSON.stringify([...this.garrison(city), 0])
      );
    }
  }

  private coffers(city: number): Goods {
    const v = 600 * rule(28, city);
    return [v, v, v, v];
  }

  private garrison(city: number): Troops {
    return [rule(25, city, 2), rule(25, city, 3), rule(25, city, 4)];
  }

  // Time ----------------------------------------------------------------------

  private async wake() {
    const [{ next }] = this.rows<{ next: number | null }>(
      `SELECT min(t) AS next FROM (SELECT min(done) AS t FROM job
       UNION ALL SELECT min(arrive) FROM march
       UNION ALL SELECT min(until) FROM battle
       UNION ALL SELECT min(until) FROM happening
       UNION ALL SELECT min(at) FROM fate)`
    );
    if (next === null) {
      await this.ctx.storage.deleteAlarm();
    } else if ((await this.ctx.storage.getAlarm()) !== next) {
      await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 50));
    }
  }

  /** Everything that came due, in the order it happened. */
  private run(now: number) {
    for (let n = 0; n < 2000; n++) {
      const [next] = this.rows<{ id: string; kind: string; t: number }>(
        `SELECT 'job' AS kind, id, done AS t FROM job WHERE done<=?1
         UNION ALL SELECT 'march', id, arrive FROM march WHERE arrive<=?1
         UNION ALL SELECT 'battle', id, until FROM battle WHERE until<=?1
         UNION ALL SELECT 'happening', id, until FROM happening WHERE until<=?1
         UNION ALL SELECT 'fate', owner, at FROM fate WHERE at<=?1
         ORDER BY t LIMIT 1`,
        now
      );
      if (!next) {
        return;
      }
      if (next.kind === "job") {
        this.finishJob(Number(next.id));
      } else if (next.kind === "march") {
        this.arrive(Number(next.id));
      } else if (next.kind === "happening") {
        this.pass(Number(next.id), next.t);
      } else if (next.kind === "fate") {
        this.visit(next.id, next.t);
      } else {
        this.decide(next.id, next.t);
      }
    }
  }

  private rations(town: Town) {
    const away = [
      ...this.rows<{ troops: Army }>(
        "SELECT troops FROM march WHERE origin=? AND kind<>'comercio'",
        town.id
      ),
      ...this.rows<{ troops: Army }>(
        "SELECT troops FROM battle WHERE origin=?",
        town.id
      ),
      ...this.rows<{ troops: Army }>(
        "SELECT foe AS troops FROM battle WHERE town=? AND since>0",
        town.id
      ),
    ];
    const all = away.reduce((n, { troops }) => add(n, troops), town.troops);
    return sum(all.map((n, i) => n * rule(7, i + 2)));
  }

  /** What the cities held by a faction lend to each of its caudillos. */
  private boost(faction: number, gift: number) {
    const key = `${faction}:${gift}`;
    let gain = this.gains.get(key);
    if (gain === undefined) {
      const cities = this.rows<{ city: number }>(
        "SELECT city FROM town JOIN player ON player.id=town.owner WHERE city>0 AND json_extract(leader,'$.faction')=?",
        faction
      ).filter(({ city }) => rule(27, city) === gift);
      gain = rule(29, sum(cities.map(({ city }) => rule(28, city))));
      this.gains.set(key, gain);
    }
    return gain;
  }

  private rates(town: Town): Goods {
    const player = this.player(town.owner);
    if (!player) {
      return [0, 0, 0, 0];
    }
    const { faction, skill } = player.leader;
    const land = province(town.x, town.y);
    const governs = this.rows(
      "SELECT 1 FROM town WHERE owner=? AND city=?",
      player.id,
      land
    ).length;
    const rates = [0, 1, 2, 3].map((r) =>
      rule(
        3,
        r,
        town.levels[r + 1],
        faction,
        skill,
        (governs ? rule(30) : 0) + this.boost(faction, r)
      )
    ) as Goods;
    const share = this.dryness(town, land);
    if (share < 1) {
      rates[0] = Math.floor(rates[0] * share);
    }
    rates[0] -= this.rations(town);
    return rates;
  }

  /** What a drought leaves of the harvest. */
  private dryness(town: Town, land: number) {
    if (!this.happening("sequia", "province", land)) {
      return 1;
    }
    return rule(37, this.happening("pozos", "town", town.id) ? 1 : 0);
  }

  /** Brings the stores of a settlement up to a moment. */
  private grow(town: Town, at: number) {
    const cap = rule(4, town.levels[STORE]);
    const hours = (Math.max(0, at - town.at) * this.haste) / HOUR;
    const rates = this.rates(town);
    town.res = town.res.map((v, r) =>
      Math.max(0, Math.min(Math.max(cap, v), v + rates[r] * hours))
    ) as Goods;
    town.at = Math.max(town.at, at);
    return rates;
  }

  /** The same, and keeps it. Call before changing anything it depends on. */
  private settle(town: Town, at: number) {
    this.grow(town, at);
    this.store(town);
    return town;
  }

  private finishJob(id: number) {
    const [job] = this.rows<Job>("SELECT * FROM job WHERE id=?", id);
    const town = this.town(job.town);
    if (!town || job.qty <= 1) {
      this.sql.exec("DELETE FROM job WHERE id=?", id);
    } else {
      this.sql.exec(
        "UPDATE job SET qty=qty-1, start=done, done=done+each WHERE id=?",
        id
      );
    }
    if (!town) {
      return;
    }
    this.settle(town, job.done);
    if (job.kind === "obra") {
      town.levels[job.what] = Math.min(TOP, town.levels[job.what] + 1);
    } else {
      town.troops[job.what - 2] += 1;
    }
    this.store(town);
  }

  // Orders --------------------------------------------------------------------

  private greet({ caudillo, id, user }: Seat) {
    const known = this.player(id);
    if (!known) {
      this.sql.exec(
        "INSERT INTO player (id,user,leader,shield,home,healed) VALUES (?,?,?,0,0,0)",
        id,
        user,
        JSON.stringify(caudillo)
      );
    } else if (JSON.stringify(known.leader) !== JSON.stringify(caudillo)) {
      for (const town of this.townsOf(id)) {
        this.settle(town, Date.now());
      }
      this.sql.exec(
        "UPDATE player SET leader=?, user=? WHERE id=?",
        JSON.stringify(caudillo),
        user,
        id
      );
    }
  }

  /** Fate looks for those who play, and forgets those who left. */
  private notice(id: string, now: number) {
    const [fate] = this.rows<{ seen: number }>(
      "SELECT seen FROM fate WHERE owner=?",
      id
    );
    if (fate && now - fate.seen > HOUR / this.haste) {
      this.sql.exec("UPDATE fate SET seen=? WHERE owner=?", now, id);
    } else if (!(fate || this.calm) && this.townsOf(id).length) {
      this.sql.exec(
        "INSERT INTO fate (owner,at,seen) VALUES (?,?,?)",
        id,
        now + this.spell(FIRST),
        now
      );
    }
  }

  private obey(seat: Seat, order: Record<string, unknown>, now: number) {
    const { id } = seat;
    const player = this.player(id) ?? refuse("No encontramos a tu caudillo.");
    const mine = () => {
      const town = natural(order.town, 1e9) ? this.town(order.town) : undefined;
      return town && town.owner === id
        ? this.settle(town, now)
        : refuse("Ese asentamiento no es tuyo.");
    };
    switch (order.op) {
      case "estado":
        break;
      case "fundacion":
        this.firstTown(player, order, now);
        break;
      case "construir":
        this.build(mine(), order, now);
        break;
      case "entrenar":
        this.train(player, mine(), order, now);
        break;
      case "marchar":
        this.sendOff(player, mine(), order, now);
        break;
      case "enviar":
        this.trade(player, mine(), order, now);
        break;
      case "cambiar":
        this.exchange(mine(), order);
        break;
      case "nombrar": {
        const town = mine();
        if (town.city) {
          refuse("Las ciudades conservan su nombre.");
        }
        this.store({ ...town, name: readName(order.name) });
        break;
      }
      case "leer":
        this.sql.exec("UPDATE report SET seen=1 WHERE owner=?", id);
        break;
      case "postura":
        this.stance(id, order, now);
        break;
      case "tratar":
        this.barter(id, mine(), order);
        break;
      case "parlamentar":
        this.parley(id, mine(), order, now);
        break;
      case "pozos":
        this.dig(mine(), now);
        break;
      default:
        refuse("Orden desconocida.");
    }
    this.notice(id, now);
    return this.view(id, now, order.mapa === true);
  }

  private crowded(x: number, y: number) {
    return this.rows(
      "SELECT 1 FROM town WHERE x BETWEEN ?1 AND ?2 AND y BETWEEN ?3 AND ?4",
      x - 1,
      x + 1,
      y - 1,
      y + 1
    ).length;
  }

  private firstTown(
    player: Player,
    order: Record<string, unknown>,
    now: number
  ) {
    if (this.townsOf(player.id).length) {
      refuse("Ya tenés un asentamiento.");
    }
    const land = order.province;
    if (!(natural(land, EMPIRE - 1) && land > 0)) {
      return refuse("Elegí una provincia.");
    }
    const name = readName(order.name);
    const [cx, cy] = [rule(22, land, 0), rule(22, land, 1)];
    const [cols, rows] = [rule(23, 0), rule(23, 1)];
    const taken = new Set<number>();
    for (const t of this.rows<Town>("SELECT x, y FROM town")) {
      for (let n = 0; n < 9; n++) {
        taken.add((t.y + Math.floor(n / 3) - 1) * cols + t.x + (n % 3) - 1);
      }
    }
    // Close to the city of the province, with some room around it.
    let spot: [number, number, number] | undefined;
    for (let cell = 0; cell < cols * rows; cell++) {
      const [x, y] = [cell % cols, Math.floor(cell / cols)];
      if (province(x, y) !== land || taken.has(cell) || !rule(24, x, y)) {
        continue;
      }
      const far = Math.hypot(x - cx, y - cy);
      const rank = far + Math.random() * 12 + (far < 5 ? 99 : 0);
      if (!spot || rank < spot[0]) {
        spot = [rank, x, y];
      }
    }
    if (!spot) {
      return refuse("No queda lugar en esa provincia. Elegí otra.");
    }
    const id = this.found(player.id, name, spot[1], spot[2], now, true);
    this.report(player.id, now, { kind: "llegada", place: name, troops: BAND });
    this.storeHero({
      ...player,
      healed: 0,
      home: id,
      shield: now + Math.round(SHIELD / this.haste),
    });
  }

  private found(
    owner: string,
    name: string,
    x: number,
    y: number,
    now: number,
    first = false
  ) {
    const [{ id }] = this.rows<{ id: number }>(
      "INSERT INTO town (owner,name,x,y,city,levels,res,at,troops,rest) VALUES (?,?,?,?,0,?,?,?,?,0) RETURNING id",
      owner,
      name,
      x,
      y,
      "[1,1,0,0,0,0,0,0,0,0]",
      first ? "[750,750,600,750]" : "[500,500,400,500]",
      now,
      JSON.stringify(first ? BAND : [0, 0, 0, 0])
    );
    this.picture = undefined;
    return id;
  }

  private pay(town: Town, price: number[]) {
    if (price.some((v, r) => town.res[r] < v)) {
      refuse("No te alcanzan los recursos.");
    }
    town.res = town.res.map((v, r) => v - price[r]) as Goods;
    this.store(town);
  }

  private jobs(town: number, kind: Job["kind"]) {
    return this.rows<Job>(
      "SELECT * FROM job WHERE town=? AND kind=? ORDER BY id",
      town,
      kind
    );
  }

  private queue(
    town: number,
    kind: Job["kind"],
    what: number,
    qty: number,
    seconds: number,
    now: number
  ) {
    const last = this.jobs(town, kind).at(-1);
    const start = last ? last.done + (last.qty - 1) * last.each : now;
    const each = Math.max(1, Math.round((seconds * 1000) / this.haste));
    this.sql.exec(
      "INSERT INTO job (town,kind,what,qty,start,each,done) VALUES (?,?,?,?,?,?,?)",
      town,
      kind,
      what,
      qty,
      start,
      each,
      start + each
    );
  }

  private build(town: Town, order: Record<string, unknown>, now: number) {
    const what = order.what;
    if (!natural(what, 9)) {
      return refuse("Esa construcción no existe.");
    }
    const jobs = this.jobs(town.id, "obra");
    if (jobs.length >= 2) {
      refuse("Tus albañiles ya tienen dos obras.");
    }
    const level =
      town.levels[what] + jobs.filter((j) => j.what === what).length + 1;
    if (level > TOP) {
      refuse("Ya está en el nivel máximo.");
    }
    if (town.levels[HOME] < rule(19, what)) {
      refuse(`Necesitás la comandancia en nivel ${rule(19, what)}.`);
    }
    this.pay(town, cost(what, level));
    this.queue(
      town.id,
      "obra",
      what,
      1,
      rule(2, what, level, town.levels[HOME]),
      now
    );
  }

  /** Everyone who counts against the houses of a settlement. */
  private mouths(town: Town) {
    const away = this.rows<{ troops: Army }>(
      "SELECT troops FROM march WHERE origin=?1 AND kind<>'comercio' UNION ALL SELECT troops FROM battle WHERE origin=?1 UNION ALL SELECT foe FROM battle WHERE town=?1 AND since>0",
      town.id
    );
    return (
      sum(town.troops) +
      sum(away.map(({ troops }) => sum(troops))) +
      sum(this.jobs(town.id, "tropa").map((j) => j.qty))
    );
  }

  /** Settlements a caudillo may hold, cities aside. */
  private reach(owner: string) {
    const towns = this.townsOf(owner).filter((t) => !t.city);
    const carts =
      sum(towns.map((t) => t.troops[3])) +
      sum(
        towns.map((t) =>
          sum(
            this.jobs(t.id, "tropa")
              .filter((j) => j.what === CART)
              .map((j) => j.qty)
          )
        )
      ) +
      this.rows("SELECT 1 FROM march WHERE owner=? AND kind='fundar'", owner)
        .length;
    return {
      limit: 1 + sum(towns.map((t) => Math.floor(t.levels[HOME] / 5))),
      planned: towns.length + carts,
      towns: towns.length,
    };
  }

  private train(
    player: Player,
    town: Town,
    order: Record<string, unknown>,
    now: number
  ) {
    const { count, what } = order;
    if (!(natural(what, CART) && what >= 2 && natural(count, 50) && count)) {
      return refuse("Elegí qué tropa y cuántos.");
    }
    const cart = what === CART;
    if (town.levels[cart ? HOME : BARRACKS] < rule(10, what)) {
      refuse(
        `Necesitás ${cart ? "la comandancia" : "el cuartel"} en nivel ${rule(10, what)}.`
      );
    }
    if (this.jobs(town.id, "tropa").length >= 5) {
      refuse("La cola está llena.");
    }
    const room = rule(6, town.levels[HOUSES], town.levels[HOME]);
    if (this.mouths(town) + count > room) {
      refuse(`No hay lugar: tus casas alojan a ${room}. Ampliá las casas.`);
    }
    if (cart) {
      const { limit, planned } = this.reach(player.id);
      if (planned + count > limit) {
        refuse(
          "Subí otra comandancia a nivel 5 o 10 para poder fundar uno más."
        );
      }
    }
    const { faction } = player.leader;
    this.pay(
      town,
      [0, 1, 2, 3].map((r) => rule(8, what, r, faction) * count)
    );
    this.queue(
      town.id,
      "tropa",
      what,
      count,
      rule(9, what, town.levels[BARRACKS]) * (1 - this.boost(faction, DRILL)),
      now
    );
  }

  private pace(player: Player, troops: Army, hero: boolean) {
    const guide = hero ? player.leader.skill : 0;
    const kinds = troops.flatMap((n, i) => (n ? [i + 2] : []));
    const slowest = Math.max(
      ...[...kinds, ...(hero ? [4] : [])].map((k) =>
        rule(12, k, player.leader.faction, guide)
      )
    );
    return slowest * (1 - this.boost(player.leader.faction, ROADS));
  }

  private depart(
    march: Omit<March, "arrive" | "depart" | "foeplay" | "id">,
    pace: number,
    now: number
  ) {
    const far = Math.hypot(march.x - march.fx, march.y - march.fy);
    this.sql.exec(
      "INSERT INTO march (owner,kind,origin,x,y,fx,fy,troops,hero,loot,name,play,depart,arrive) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      march.owner,
      march.kind,
      march.origin,
      march.x,
      march.y,
      march.fx,
      march.fy,
      JSON.stringify(march.troops),
      march.hero,
      JSON.stringify(march.loot),
      march.name,
      march.play,
      now,
      now + Math.max(1000, Math.round((far * pace * 1000) / this.haste))
    );
  }

  /** Who can be fought on an open cell. Smugglers only wait for their client. */
  private bandAt(x: number, y: number, now: number, client = "") {
    const [cart] = this.rows<Happening>(
      "SELECT * FROM happening WHERE kind='trato' AND owner=? AND x=? AND y=?",
      client,
      x,
      y
    );
    if (cart) {
      return cart.level;
    }
    const level = rule(15, x, y);
    const gone = this.rows(
      "SELECT 1 FROM band WHERE x=? AND y=? AND until>?",
      x,
      y,
      now
    ).length;
    return level && !gone ? level : 0;
  }

  private sendOff(
    player: Player,
    town: Town,
    order: Record<string, unknown>,
    now: number
  ) {
    const { x, y } = order;
    const hero = order.hero === true;
    if (!(natural(x, rule(23, 0) - 1) && natural(y, rule(23, 1) - 1))) {
      return refuse("Elegí un destino.");
    }
    if (order.kind === "fundar") {
      return this.settlers(player, town, x, y, readName(order.name), now);
    }
    if (!naturals(order.troops, 3, 1000)) {
      return refuse("Elegí las tropas.");
    }
    const troops = [...(order.troops as Troops), 0] as Army;
    if (troops.some((n, i) => n > town.troops[i])) {
      refuse("No tenés tantas tropas ahí.");
    }
    if (hero && (player.home !== town.id || player.healed > now)) {
      refuse("Tu caudillo no está disponible en ese asentamiento.");
    }
    if (!(sum(troops) || hero)) {
      refuse("Elegí al menos un soldado.");
    }
    if (sum(troops) > rule(26, 0)) {
      refuse(`Un ejército lleva hasta ${rule(26, 0)} soldados.`);
    }
    const target = this.townAt(x, y);
    const own = target?.owner === player.id;
    if (target?.id === town.id) {
      refuse("Ya están ahí.");
    }
    if (order.kind === "refuerzo" && !own) {
      refuse("Solo podés reforzar asentamientos tuyos.");
    }
    if (order.kind === "ataque") {
      this.declare(player, target, this.bandAt(x, y, now, player.id), now);
    } else if (order.kind !== "refuerzo") {
      refuse("Orden desconocida.");
    }
    town.troops = town.troops.map((n, i) => n - troops[i]) as Army;
    this.store(town);
    if (hero) {
      const { shield } = this.player(player.id) ?? player;
      this.storeHero({ ...player, home: 0, shield });
    }
    this.depart(
      {
        fx: town.x,
        fy: town.y,
        hero: Number(hero),
        kind: order.kind as Errand,
        loot: [0, 0, 0, 0],
        name: "",
        origin: town.id,
        owner: player.id,
        play: Number(order.play === true),
        troops,
        x,
        y,
      },
      this.pace(player, troops, hero),
      now
    );
  }

  /** Whether an attack is allowed, and what it costs the attacker's shield. */
  private declare(
    player: Player,
    target: Town | undefined,
    band: number,
    now: number
  ) {
    if (!(target || band)) {
      refuse("Ahí no hay a quién atacar.");
    }
    if (target?.owner === player.id) {
      refuse("Ese asentamiento es tuyo.");
    }
    const foe = this.player(target?.owner ?? null);
    if (!foe) {
      return;
    }
    if (foe.leader.faction === player.leader.faction) {
      refuse(`${foe.user} es de tu misma facción.`);
    }
    if (foe.shield > now && !target?.city) {
      refuse(`${foe.user} todavía está bajo protección de principiante.`);
    }
    if (player.shield > now) {
      this.storeHero({ ...player, shield: now });
    }
  }

  private settlers(
    player: Player,
    town: Town,
    x: number,
    y: number,
    name: string,
    now: number
  ) {
    if (town.troops[3] < 1) {
      refuse("Necesitás una caravana de colonos en ese asentamiento.");
    }
    if (!rule(24, x, y) || this.crowded(x, y)) {
      refuse("Ahí no se puede fundar. Buscá un lugar libre, sin vecinos.");
    }
    town.troops[3] -= 1;
    this.store(town);
    const troops: Army = [0, 0, 0, 1];
    this.depart(
      {
        fx: town.x,
        fy: town.y,
        hero: 0,
        kind: "fundar",
        loot: [0, 0, 0, 0],
        name,
        origin: town.id,
        owner: player.id,
        play: 0,
        troops,
        x,
        y,
      },
      this.pace(player, troops, false),
      now
    );
  }

  private trade(
    player: Player,
    town: Town,
    order: Record<string, unknown>,
    now: number
  ) {
    const target = natural(order.to, 1e9) ? this.town(order.to) : undefined;
    if (!target || target.owner !== player.id || target.id === town.id) {
      return refuse("Elegí otro asentamiento tuyo.");
    }
    if (!(naturals(order.goods, 4, 1e6) && sum(order.goods as Goods))) {
      return refuse("Elegí cuánto mandar.");
    }
    const goods = order.goods as Goods;
    const busy = sum(
      this.rows<{ loot: Goods }>(
        "SELECT loot FROM march WHERE origin=? AND kind='comercio'",
        town.id
      ).map(({ loot }) => sum(loot))
    );
    const carts = rule(21, town.levels[SHOP]) - busy;
    if (sum(goods) > carts) {
      refuse(
        town.levels[SHOP]
          ? `Tus carretas pueden llevar ${Math.max(0, carts)} más.`
          : "Necesitás una pulpería."
      );
    }
    this.pay(town, goods);
    this.depart(
      {
        fx: town.x,
        fy: town.y,
        hero: 0,
        kind: "comercio",
        loot: goods,
        name: "",
        origin: town.id,
        owner: player.id,
        play: 0,
        troops: [0, 0, 0, 0],
        x: target.x,
        y: target.y,
      },
      rule(12, 0, player.leader.faction, 0),
      now
    );
  }

  private exchange(town: Town, order: Record<string, unknown>) {
    const { amount, give, take } = order;
    if (
      !(
        natural(give, 3) &&
        natural(take, 3) &&
        give !== take &&
        natural(amount, 1e6) &&
        amount
      )
    ) {
      return refuse("Elegí qué cambiar.");
    }
    if (!town.levels[SHOP]) {
      refuse("Necesitás una pulpería.");
    }
    const price = [0, 0, 0, 0];
    price[give] = amount;
    this.pay(town, price);
    town.res[take] = Math.max(
      town.res[take],
      Math.min(
        rule(4, town.levels[STORE]),
        town.res[take] + Math.floor(amount * rule(20, town.levels[SHOP]))
      )
    );
    this.store(town);
  }

  // Marches -------------------------------------------------------------------

  private arrive(id: number) {
    const [march] = this.rows<March>("SELECT * FROM march WHERE id=?", id);
    const now = march.arrive;
    const origin = this.town(march.origin);
    if (origin) {
      this.settle(origin, now);
    }
    this.sql.exec("DELETE FROM march WHERE id=?", id);
    const player = this.player(march.owner);
    const target = this.townAt(march.x, march.y);
    if (outsider(march.owner) && target?.owner) {
      this.besiege(march, target, now);
    }
    if (!player) {
      return;
    }
    if (march.kind === "ataque" && target?.owner !== march.owner) {
      this.siege(player, march, target, now);
    } else if (march.kind === "fundar") {
      this.arriveSettlers(player, march, now);
    } else if (target?.owner === march.owner) {
      this.receive(player, march, target, now);
    } else if (march.kind === "vuelta") {
      // Home changed hands while they were away. They join the first town left.
      const [refuge] = this.townsOf(player.id);
      if (refuge) {
        this.receive(player, march, refuge, now);
      }
    } else {
      this.goHome(player, march, march.troops, march.loot, now);
    }
  }

  private receive(player: Player, march: March, town: Town, now: number) {
    this.settle(town, now);
    town.troops = add(town.troops, march.troops);
    this.stow(town, march.loot);
    if (march.hero) {
      this.storeHero({ ...player, home: town.id });
    }
    if (march.kind === "comercio" || march.kind === "refuerzo") {
      this.report(player.id, now, {
        kind: march.kind,
        loot: march.loot,
        place: town.name,
        troops: march.troops,
      });
    }
  }

  private arriveSettlers(player: Player, march: March, now: number) {
    const { limit, towns } = this.reach(player.id);
    if (
      towns < limit &&
      rule(24, march.x, march.y) &&
      !this.crowded(march.x, march.y)
    ) {
      this.found(player.id, march.name, march.x, march.y, now);
      this.report(player.id, now, { kind: "fundar", place: march.name });
      return;
    }
    this.report(player.id, now, { kind: "ocupado", place: march.name });
    this.goHome(player, march, march.troops, march.loot, now);
  }

  private goHome(
    player: Player,
    from: { hero: number; origin: number; x: number; y: number },
    troops: Army,
    loot: Goods,
    now: number
  ) {
    const home = this.town(from.origin);
    const own = home?.owner === player.id ? home : this.townsOf(player.id)[0];
    if (!(own && sum(troops) + from.hero)) {
      return;
    }
    this.depart(
      {
        fx: from.x,
        fy: from.y,
        hero: from.hero,
        kind: "vuelta",
        loot,
        name: "",
        origin: own.id,
        owner: player.id,
        play: 0,
        troops,
        x: own.x,
        y: own.y,
      },
      this.pace(player, troops, from.hero > 0),
      now
    );
  }

  // Battles -------------------------------------------------------------------

  private siege(
    player: Player,
    march: March,
    target: Town | undefined,
    now: number
  ) {
    const band = target ? 0 : this.bandAt(march.x, march.y, now, player.id);
    if (!(target || band)) {
      this.report(player.id, now, { kind: "vacio", x: march.x, y: march.y });
      this.goHome(player, march, march.troops, march.loot, now);
      return;
    }
    const foe = this.player(target?.owner ?? null);
    if (
      foe &&
      (foe.leader.faction === player.leader.faction ||
        (foe.shield > now && !target?.city))
    ) {
      this.report(player.id, now, { kind: "protegido", place: target?.name });
      this.goHome(player, march, march.troops, march.loot, now);
      return;
    }
    this.besiege(march, target, now);
  }

  /** Two hosts face each other, for as long as somebody wants to lead one. */
  private besiege(march: March, target: Town | undefined, now: number) {
    const foe = this.player(target?.owner ?? null);
    const [cart] = target
      ? []
      : this.rows<Happening>(
          "SELECT * FROM happening WHERE kind='trato' AND owner=? AND x=? AND y=?",
          march.owner,
          march.x,
          march.y
        );
    if (cart) {
      // Nobody trades with whoever sent soldiers.
      this.sql.exec("DELETE FROM happening WHERE id=?", cart.id);
    }
    this.sql.exec(
      "INSERT INTO battle (id,owner,origin,town,x,y,troops,hero,foeowner,foe,foehero,play,foeplay,until,since) VALUES (?,?,?,?,?,?,?,?,?,'[0,0,0]',0,?,?,?,0)",
      crypto.randomUUID(),
      march.owner,
      march.origin,
      target?.id ?? 0,
      march.x,
      march.y,
      JSON.stringify(march.troops),
      march.hero,
      cart ? smugglers(cart.level) : (target?.owner ?? null),
      march.play,
      Number(foe !== undefined && march.foeplay > 0),
      // Without anyone who wants to lead it, luck decides on the spot.
      now + (march.play || (foe && march.foeplay) ? this.patience() : 0)
    );
  }

  private patience() {
    return Math.round(WAIT / this.haste);
  }

  /** Each side says whether it means to be there in person. */
  private stance(id: string, order: Record<string, unknown>, now: number) {
    const play = Number(order.play === true);
    if (natural(order.march, 1e12)) {
      const [march] = this.rows<March>(
        "SELECT * FROM march WHERE id=? AND kind='ataque'",
        order.march
      );
      const mine = march?.owner === id;
      if (!(march && (mine || this.townAt(march.x, march.y)?.owner === id))) {
        return refuse("Esa marcha ya llegó.");
      }
      this.sql.exec(
        `UPDATE march SET ${mine ? "play" : "foeplay"}=? WHERE id=?`,
        play,
        march.id
      );
      return;
    }
    const battle = this.battleOf(id, order.battle);
    if (battle.since) {
      refuse("Esa batalla ya empezó. Entrá para dirigirla.");
    }
    const mine = battle.owner === id;
    this.sql.exec(
      `UPDATE battle SET ${mine ? "play" : "foeplay"}=? WHERE id=?`,
      play,
      battle.id
    );
    if (!(play || (mine ? battle.foeplay : battle.play))) {
      this.decide(battle.id, now);
    }
  }

  private battleOf(player: string, id: unknown): Battle {
    const [battle] =
      typeof id === "string"
        ? this.rows<Battle>("SELECT * FROM battle WHERE id=?", id)
        : [];
    if (!battle || (battle.owner !== player && battle.foeowner !== player)) {
      return refuse("Esa batalla ya terminó.");
    }
    return battle;
  }

  /** Fixes who fights and takes the defenders out of their settlement. */
  private open(battle: Battle, now: number) {
    const town = battle.town ? this.town(battle.town) : undefined;
    if (
      town &&
      this.rows("SELECT 1 FROM battle WHERE town=? AND since>0", town.id).length
    ) {
      refuse("Ya hay otra batalla en ese lugar. Esperá a que termine.");
    }
    if (town) {
      this.settle(town, now);
      if (!town.owner && now - town.rest > MILITIA_BACK / this.haste) {
        town.troops = [...this.garrison(town.city), 0] as Army;
        town.res = this.coffers(town.city);
      }
      battle.foe = this.defenders(town);
      battle.foeowner = town.owner;
      const chief = this.player(town.owner);
      if (chief && chief.home === town.id && chief.healed <= now) {
        battle.foehero = 1;
      }
      town.troops = town.troops.map((n, i) => n - (battle.foe[i] ?? 0)) as Army;
      this.store(town);
    } else {
      const level = this.outlaws(battle);
      battle.foe = [2, 3, 4].map((k) => rule(16, level, k)) as Troops;
    }
    battle.since = now;
    battle.until = now + FIGHT_LIMIT;
    this.sql.exec(
      "UPDATE battle SET foe=?, foeowner=?, foehero=?, since=?, until=? WHERE id=?",
      JSON.stringify(battle.foe),
      battle.foeowner,
      battle.foehero,
      battle.since,
      battle.until,
      battle.id
    );
    return battle;
  }

  private outlaws({ foeowner, x, y }: Battle) {
    return outsider(foeowner) ? Number(foeowner?.slice(2)) : rule(15, x, y);
  }

  /** The walls have a limit; past it, everyone sends a fair share. */
  private defenders(town: Town): Troops {
    const all = town.troops.slice(0, 3) as Troops;
    const share = Math.min(1, rule(26, 1) / Math.max(1, sum(all)));
    return all.map((n) => Math.floor(n * share)) as Troops;
  }

  private fight(battle: Battle): Fight {
    const town = battle.town ? this.town(battle.town) : undefined;
    const attacker = this.player(battle.owner);
    const defender = this.player(battle.foeowner);
    const land = province(battle.x, battle.y);
    const empire = land >= EMPIRE;
    const side = (player: Player | undefined, name: string): Side => ({
      leader: player ? { ...player.leader } : null,
      name: player?.user ?? name,
    });
    const militia = empire ? "Imperio del Brasil" : "Milicia de la ciudad";
    const patrol = empire ? "Patrulla imperial" : "Bandoleros";
    const cart = outsider(battle.foeowner);
    const band = cart ? alias(cart) : patrol;
    return {
      id: battle.id,
      place: town?.name ?? band,
      setup: [
        rule(18, battle.x, battle.y),
        // Without a caudillo they fight like the outlaws of the country.
        attacker?.leader.faction ?? 4,
        attacker?.leader.skill ?? 0,
        battle.hero,
        ...battle.troops.slice(0, 3),
        defender?.leader.faction ?? (empire && !cart ? 1 : 4),
        defender?.leader.skill ?? 0,
        battle.foehero,
        ...battle.foe,
        town ? 1 : 0,
        ...(town?.levels ?? new Array(TOP).fill(0)),
      ],
      sides: [
        side(attacker, alias(battle.owner)),
        {
          ...side(defender, town ? militia : band),
          ...(empire && !cart && { empire }),
        },
      ],
    };
  }

  private enter(seat: Seat, id: string, now: number) {
    let battle = this.battleOf(seat.id, id);
    if (!battle.since) {
      battle = this.open(battle, now);
    }
    return {
      fight: this.fight(battle),
      player: seat.id,
      team: battle.owner === seat.id ? 0 : 1,
    };
  }

  /** Nobody came to lead: strength and luck settle it. */
  private decide(id: string, now: number) {
    let [battle] = this.rows<Battle>("SELECT * FROM battle WHERE id=?", id);
    if (!battle.since) {
      try {
        battle = this.open(battle, now);
      } catch (cause) {
        if (!(cause instanceof Refusal)) {
          throw cause;
        }
        // Another battle holds the place. Try again in a minute.
        this.sql.exec("UPDATE battle SET until=? WHERE id=?", now + 60_000, id);
        return;
      }
    }
    this.settleBattle(id, reckon(this.fight(battle).setup), now);
  }

  private settleBattle(id: string, outcome: Outcome, now: number, led = false) {
    const [battle] = this.rows<Battle>("SELECT * FROM battle WHERE id=?", id);
    if (!battle?.since) {
      return;
    }
    const origin = this.town(battle.origin);
    if (origin) {
      this.settle(origin, now);
    }
    const town = battle.town ? this.town(battle.town) : undefined;
    if (town) {
      this.settle(town, now);
    }
    this.sql.exec("DELETE FROM battle WHERE id=?", id);
    const attacker = this.player(battle.owner);
    const place = this.fight(battle).place;
    const conquered = Boolean(outcome.won && town?.city && attacker);
    this.note(led ? "batalla:dirigida" : "batalla:sola", now);
    if (conquered) {
      this.note("conquista", now);
    }
    let loot: Goods = [0, 0, 0, 0];
    if (outcome.won && !conquered) {
      loot = this.plunder(battle, town, outcome);
    }
    if (town) {
      this.afterDefence(battle, town, outcome, conquered, now);
    }
    const common = {
      conquered,
      foe: battle.foe,
      foeHero: battle.foehero > 0,
      foeHeroFell: battle.foehero > 0 && !outcome.foeHero,
      foeLeft: outcome.foe,
      foeName: this.player(battle.foeowner)?.user ?? place,
      hero: battle.hero > 0,
      heroFell: battle.hero > 0 && !outcome.hero,
      kind: "batalla",
      left: outcome.left,
      loot,
      name: attacker?.user ?? alias(battle.owner),
      place,
      raid: outsider(battle.owner) !== undefined,
      sent: battle.troops.slice(0, 3),
      x: battle.x,
      y: battle.y,
    };
    if (battle.foeowner && !outsider(battle.foeowner)) {
      this.report(battle.foeowner, now, {
        ...common,
        spoils:
          common.raid && town && !outcome.won
            ? this.spoils(battle, town.id)
            : undefined,
        side: 1,
        won: !outcome.won,
      });
    }
    if (!attacker) {
      return;
    }
    this.report(attacker.id, now, { ...common, side: 0, won: outcome.won });
    this.afterAttack(attacker, battle, outcome, { conquered, loot }, now);
  }

  /** The cattle a beaten raid leaves behind goes to whoever stood up to it. */
  private spoils(battle: Battle, id: number) {
    const town = this.town(id);
    const goods = [0, 1, 2, 3].map((r) =>
      rule(36, sum(battle.troops), r)
    ) as Goods;
    if (town) {
      this.stow(town, goods);
    }
    return goods;
  }

  /** Puts away what fits. What was already over the limit stays. */
  private stow(town: Town, goods: number[]) {
    const cap = rule(4, town.levels[STORE]);
    town.res = town.res.map((v, r) =>
      Math.max(v, Math.min(cap, v + goods[r]))
    ) as Goods;
    this.store(town);
  }

  private plunder(
    battle: Battle,
    town: Town | undefined,
    outcome: Outcome
  ): Goods {
    if (!town) {
      const v = rule(17, this.outlaws(battle));
      return [v, v, v, v];
    }
    const safe = rule(5, town.levels[STORE]);
    const loose = town.res.map((v) => Math.max(0, Math.floor(v - safe)));
    const carry =
      sum(outcome.left.map((n, i) => n * rule(11, i + 2))) +
      (outcome.hero ? rule(11, 4) : 0);
    const share = Math.min(1, carry / Math.max(1, sum(loose)));
    return loose.map((v) => Math.floor(v * share)) as Goods;
  }

  private afterDefence(
    battle: Battle,
    town: Town,
    outcome: Outcome,
    conquered: boolean,
    now: number
  ) {
    town.rest = now;
    if (outcome.won && !conquered) {
      const taken = this.plunder(battle, town, outcome);
      town.res = town.res.map((v, r) => v - taken[r]) as Goods;
    }
    const chief = this.player(battle.foeowner);
    const attackerFaction = this.player(battle.owner)?.leader.faction;
    if (conquered) {
      this.sql.exec("DELETE FROM job WHERE town=?", town.id);
      this.settleAll(
        [attackerFaction, chief?.leader.faction].filter((f) => f !== undefined),
        now
      );
      this.gains.clear();
      this.picture = undefined;
      // The militia of a city nobody had claimed joins whoever proves worthy.
      const joins = [2, 3, 4].map((k) => (chief ? 0 : rule(31, town.city, k)));
      town.owner = battle.owner;
      town.troops = add([...outcome.left, 0] as Army, joins);
      if (chief && chief.home === town.id) {
        this.escape(chief, town.id, outcome.foeHero ? 0 : now + this.wound());
      }
    } else {
      town.troops = add(town.troops, outcome.foe);
      if (chief && battle.foehero && !outcome.foeHero) {
        this.storeHero({ ...chief, healed: now + this.wound() });
      }
    }
    this.store(town);
    if (conquered) {
      this.redirect(town, now);
    }
  }

  /** Armies still waiting outside a city meet its new owner. */
  private redirect(town: Town, now: number) {
    const master = this.player(town.owner);
    for (const battle of this.rows<Battle>(
      "SELECT * FROM battle WHERE town=? AND since=0",
      town.id
    )) {
      const chief = this.player(battle.owner);
      if (chief && chief.leader.faction !== master?.leader.faction) {
        this.sql.exec(
          "UPDATE battle SET foeowner=?, until=? WHERE id=?",
          town.owner,
          now + this.patience(),
          battle.id
        );
        continue;
      }
      this.sql.exec("DELETE FROM battle WHERE id=?", battle.id);
      if (chief) {
        this.goHome(chief, battle, battle.troops, [0, 0, 0, 0], now);
      }
    }
  }

  /** A city that changes hands changes the output of whole factions. */
  private settleAll(factions: number[], now: number) {
    for (const town of this.rows<Town>(
      `SELECT town.* FROM town JOIN player ON player.id=town.owner WHERE json_extract(leader,'$.faction') IN (${factions.map(Number).join(",")})`
    )) {
      this.settle(town, now);
    }
  }

  private wound() {
    return Math.round(WOUND / this.haste);
  }

  /** The leader of a lost city reappears in another settlement. */
  private escape(chief: Player, lost: number, healed: number) {
    const refuge = this.townsOf(chief.id).find((t) => t.id !== lost);
    this.storeHero({ ...chief, healed, home: refuge?.id ?? 0 });
  }

  private afterAttack(
    attacker: Player,
    battle: Battle,
    outcome: Outcome,
    { conquered, loot }: { conquered: boolean; loot: Goods },
    now: number
  ) {
    if (outcome.won && !(battle.town || outsider(battle.foeowner))) {
      const back = Math.round((BAND_BACK * (1 + Math.random())) / this.haste);
      this.sql.exec(
        "INSERT INTO band (x,y,until) VALUES (?1,?2,?3) ON CONFLICT(x,y) DO UPDATE SET until=?3",
        battle.x,
        battle.y,
        now + back
      );
      this.picture = undefined;
    }
    if (battle.hero && !outcome.hero) {
      const home = this.town(battle.origin);
      const refuge = home?.owner === attacker.id ? home : undefined;
      this.storeHero({
        ...attacker,
        healed: now + this.wound(),
        home: refuge?.id ?? this.townsOf(attacker.id)[0]?.id ?? 0,
      });
    }
    if (conquered) {
      if (outcome.hero) {
        this.storeHero({ ...attacker, home: battle.town });
      }
      return;
    }
    this.goHome(
      attacker,
      { ...battle, hero: Number(outcome.hero) },
      [...outcome.left, 0] as Army,
      loot,
      now
    );
  }

  // Events --------------------------------------------------------------------

  /** Counts what happens in the world, day by day and without names. */
  private note(what: string, now: number) {
    this.sql.exec(
      "INSERT INTO annal (day,what,n) VALUES (?,?,1) ON CONFLICT(day,what) DO UPDATE SET n=n+1",
      dayOf(now),
      what
    );
  }

  /** Every row of the world, to keep somewhere else. */
  private copy(now: number) {
    const names = this.sql
      .exec(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf%' ESCAPE '\\' ORDER BY name"
      )
      .toArray();
    return {
      at: now,
      tables: Object.fromEntries(
        names.map(({ name }) => [
          name,
          this.sql.exec(`SELECT * FROM "${name}"`).toArray(),
        ])
      ),
    };
  }

  private census(since: string, now: number) {
    return {
      annals: this.rows(
        "SELECT what, SUM(n) AS n FROM annal WHERE day>=? GROUP BY what",
        since
      ),
      cities: this.rows("SELECT 1 FROM town WHERE city>0 AND owner IS NOT NULL")
        .length,
      factions: this.rows(
        "SELECT json_extract(leader,'$.faction') AS faction, COUNT(*) AS n FROM player WHERE id IN (SELECT owner FROM town) GROUP BY 1"
      ),
      live: {
        battles: this.rows("SELECT 1 FROM battle WHERE since>0").length,
        droughts: this.rows(
          "SELECT 1 FROM happening WHERE kind='sequia' AND until>?",
          now
        ).length,
        marches: this.rows("SELECT 1 FROM march").length,
      },
      rulers: this.rows(
        "SELECT DISTINCT owner FROM town WHERE owner IS NOT NULL"
      ).length,
      towns: this.rows("SELECT 1 FROM town WHERE city=0 AND owner IS NOT NULL")
        .length,
    };
  }

  /** Milliseconds of one of the spans the rules give in hours. */
  private spell(which: number) {
    return Math.round((rule(40, which) * HOUR) / this.haste);
  }

  private happening(
    kind: Happening["kind"],
    field: "owner" | "province" | "town",
    value: number | string
  ): Happening | undefined {
    return this.rows<Happening>(
      `SELECT * FROM happening WHERE kind=? AND ${field}=?`,
      kind,
      value
    )[0];
  }

  private begin(
    data: Partial<Happening> & Pick<Happening, "kind" | "since" | "until">
  ) {
    this.note(`evento:${data.kind}`, data.since);
    this.sql.exec(
      "INSERT INTO happening (kind,owner,town,province,x,y,level,terms,since,until) VALUES (?,?,?,?,?,?,?,?,?,?)",
      data.kind,
      data.owner ?? "",
      data.town ?? 0,
      data.province ?? 0,
      data.x ?? 0,
      data.y ?? 0,
      data.level ?? 0,
      JSON.stringify(data.terms ?? [0, 0, 0, 0]),
      data.since,
      data.until
    );
  }

  /** About once a day something happens to everyone who plays. */
  private visit(owner: string, now: number) {
    const [{ seen }] = this.rows<{ seen: number }>(
      "SELECT seen FROM fate WHERE owner=?",
      owner
    );
    const player = this.player(owner);
    const towns = this.townsOf(owner);
    if (!(player && towns.length) || now - seen > ASLEEP / this.haste) {
      this.sql.exec("DELETE FROM fate WHERE owner=?", owner);
      return;
    }
    this.sql.exec(
      "UPDATE fate SET at=? WHERE owner=?",
      now + this.spell(REST) + Math.round(this.spell(WHIM) * Math.random()),
      owner
    );
    const town = towns[Math.floor(Math.random() * towns.length)];
    const omen =
      this.omens.shift() ??
      rule(39, Math.random(), Number(player.shield > now));
    // Whatever cannot happen now leaves its turn to the smugglers.
    if (
      !(
        (omen === RAID && this.raid(town, now)) ||
        (omen === DROUGHT && this.parch(town, now))
      )
    ) {
      this.offer(owner, town, now);
    }
  }

  private raid(town: Town, now: number) {
    if (
      this.rows(
        "SELECT 1 FROM march WHERE owner LIKE '~%' AND x=? AND y=?",
        town.x,
        town.y
      ).length
    ) {
      return false;
    }
    const cols = rule(23, 0);
    const border = rule(41, town.x, town.y);
    const cell =
      border < 0 ? rule(42, town.x, town.y, 8, 14, Math.random()) : border;
    if (cell < 0) {
      return false;
    }
    const [fx, fy] = [cell % cols, Math.floor(cell / cols)];
    const luck = Math.random();
    const owner = raiders(border < 0 ? 0 : province(fx, fy));
    const troops = [2, 3, 4].map((k) =>
      rule(32, sum(town.levels), k, Number(border >= 0), luck)
    );
    this.sql.exec(
      "INSERT INTO march (owner,kind,origin,x,y,fx,fy,troops,hero,loot,name,play,depart,arrive) VALUES (?,'ataque',0,?,?,?,?,?,0,'[0,0,0,0]','',0,?,?)",
      owner,
      town.x,
      town.y,
      fx,
      fy,
      JSON.stringify([...troops, 0]),
      now,
      now + this.spell(WARNING)
    );
    this.note("evento:malon", now);
    this.report(town.owner ?? "", now, {
      kind: "malon",
      name: alias(owner),
      place: town.name,
    });
    return true;
  }

  /** They know what is missing in a town, and what there is too much of. */
  private offer(owner: string, town: Town, now: number) {
    if (this.happening("trato", "owner", owner)) {
      return;
    }
    this.settle(town, now);
    const cols = rule(23, 0);
    for (let n = 0; n < 12; n++) {
      const cell = rule(42, town.x, town.y, 3, 6, Math.random());
      const [x, y] = [cell % cols, Math.floor(cell / cols)];
      if (cell < 0 || this.crowded(x, y)) {
        continue;
      }
      const [least, most] = [Math.min(...town.res), Math.max(...town.res)];
      const give = town.res.indexOf(least);
      const ask = town.res.lastIndexOf(most);
      const store = town.levels[STORE];
      this.begin({
        kind: "trato",
        level: rule(33, sum(town.levels)),
        owner,
        since: now,
        terms: [
          give,
          rule(34, store, 1),
          ask === give ? (give + 1) % 4 : ask,
          rule(34, store, 0),
        ],
        town: town.id,
        until: now + this.spell(STAY),
        x,
        y,
      });
      this.report(owner, now, { kind: "trato", place: town.name });
      return;
    }
  }

  private parch(town: Town, now: number) {
    const land = province(town.x, town.y);
    if (this.happening("sequia", "province", land)) {
      return false;
    }
    const until = now + this.spell(DRY);
    this.settleLand(land, now, { kind: "sequia", until });
    this.begin({ kind: "sequia", province: land, since: now, until });
    this.picture = undefined;
    return true;
  }

  /** Brings a whole province up to date and tells its caudillos why. */
  private settleLand(land: number, now: number, news: object) {
    const told = new Set<string>();
    for (const town of this.rows<Town>(
      "SELECT * FROM town WHERE owner IS NOT NULL"
    )) {
      if (province(town.x, town.y) !== land) {
        continue;
      }
      this.settle(town, now);
      if (town.owner && !told.has(town.owner)) {
        told.add(town.owner);
        this.report(town.owner, now, { ...news, province: land });
      }
    }
  }

  /** Smugglers leave and rain returns. */
  private pass(id: number, now: number) {
    const [gone] = this.rows<Happening>(
      "SELECT * FROM happening WHERE id=?",
      id
    );
    if (gone?.kind === "sequia") {
      this.settleLand(gone.province, now, { kind: "lluvia" });
      this.sql.exec(
        "DELETE FROM happening WHERE kind='pozos' AND province=?",
        gone.province
      );
      this.picture = undefined;
    }
    this.sql.exec("DELETE FROM happening WHERE id=?", id);
  }

  private barter(id: string, town: Town, order: Record<string, unknown>) {
    const deal = this.happening("trato", "owner", id);
    if (!deal || deal.town !== town.id) {
      return refuse("Los contrabandistas ya se fueron.");
    }
    if (order.play === true) {
      const [give, given, ask, asked] = deal.terms;
      const price = [0, 0, 0, 0];
      const goods = [0, 0, 0, 0];
      price[ask] = asked;
      goods[give] = given;
      this.pay(town, price);
      this.stow(town, goods);
    }
    this.sql.exec("DELETE FROM happening WHERE id=?", deal.id);
  }

  /** Rations and silver, as so many treaties of the frontier. */
  private parley(
    id: string,
    town: Town,
    order: Record<string, unknown>,
    now: number
  ) {
    const [march] = natural(order.march, 1e12)
      ? this.rows<March>(
          "SELECT * FROM march WHERE id=? AND owner LIKE '~%' AND x=? AND y=?",
          order.march,
          town.x,
          town.y
        )
      : [];
    if (!march) {
      return refuse("Ya es tarde para parlamentar.");
    }
    this.pay(town, this.tribute(town));
    this.sql.exec("DELETE FROM march WHERE id=?", march.id);
    this.report(id, now, {
      kind: "pacto",
      name: alias(march.owner),
      place: town.name,
    });
  }

  private tribute(town: Town) {
    return [0, 1, 2, 3].map((r) => rule(35, sum(town.levels), r));
  }

  private dig(town: Town, now: number) {
    const land = province(town.x, town.y);
    const drought = this.happening("sequia", "province", land);
    if (!drought) {
      return refuse("Ya volvió la lluvia.");
    }
    if (this.happening("pozos", "town", town.id)) {
      refuse("Los pozos ya están hechos.");
    }
    this.pay(
      town,
      [0, 1, 2, 3].map((r) => rule(38, town.levels[FARM], r))
    );
    this.begin({
      kind: "pozos",
      owner: town.owner ?? "",
      province: land,
      since: now,
      town: town.id,
      // They outlast the drought, whose end counts what they saved.
      until: drought.until + 1000,
    });
  }

  private report(owner: string, at: number, data: unknown) {
    this.sql.exec(
      "INSERT INTO report (owner,at,data,seen) VALUES (?,?,?,0)",
      owner,
      at,
      JSON.stringify(data)
    );
    this.sql.exec(
      "DELETE FROM report WHERE owner=?1 AND id NOT IN (SELECT id FROM report WHERE owner=?1 ORDER BY id DESC LIMIT 40)",
      owner
    );
  }

  private forget(id: string, now: number) {
    const cities = this.townsOf(id).filter((t) => t.city);
    const faction = this.player(id)?.leader.faction;
    if (cities.length && faction !== undefined) {
      this.settleAll([faction], now);
    }
    this.gains.clear();
    this.picture = undefined;
    for (const town of cities) {
      this.store({ ...town, at: now, owner: null, rest: now });
      this.sql.exec("DELETE FROM job WHERE town=?", town.id);
    }
    this.sql.exec(
      "DELETE FROM job WHERE town IN (SELECT id FROM town WHERE owner=?)",
      id
    );
    this.sql.exec("DELETE FROM town WHERE owner=?", id);
    this.sql.exec("DELETE FROM march WHERE owner=?", id);
    this.sql.exec("DELETE FROM battle WHERE owner=?", id);
    this.sql.exec("DELETE FROM report WHERE owner=?", id);
    this.sql.exec("DELETE FROM fate WHERE owner=?", id);
    this.sql.exec("DELETE FROM happening WHERE owner=?", id);
    this.sql.exec("DELETE FROM player WHERE id=?", id);
    // Whoever was fighting them goes home with everyone who had set out.
    for (const battle of this.rows<Battle>(
      "SELECT * FROM battle WHERE foeowner=?",
      id
    )) {
      this.sql.exec("DELETE FROM battle WHERE id=?", battle.id);
      const attacker = this.player(battle.owner);
      if (attacker) {
        this.goHome(attacker, battle, battle.troops, [0, 0, 0, 0], now);
      }
    }
  }

  // What a player sees ----------------------------------------------------------

  private view(id: string, now: number, withMap: boolean) {
    const player = this.player(id);
    const towns = this.townsOf(id).map((town) => {
      const rates = this.grow(town, now);
      return {
        ...town,
        jobs: this.rows<Job>(
          "SELECT * FROM job WHERE town=? ORDER BY id",
          town.id
        ),
        // Until when it does not rain, and whether there are wells.
        dry: this.happening("sequia", "province", province(town.x, town.y))
          ?.until,
        mouths: this.mouths(town),
        rates,
        wells: this.happening("pozos", "town", town.id) !== undefined,
      };
    });
    const label = (x: number, y: number) => this.townAt(x, y)?.name ?? "";
    const marches = this.rows<March>(
      "SELECT * FROM march WHERE owner=? ORDER BY arrive",
      id
    ).map(({ foeplay: _, owner: __, ...m }) => ({
      ...m,
      from: label(m.fx, m.fy),
      to: label(m.x, m.y) || m.name,
    }));
    const threats = towns.flatMap((town) =>
      this.rows<March>(
        "SELECT * FROM march WHERE kind='ataque' AND owner<>? AND x=? AND y=? ORDER BY arrive",
        id,
        town.x,
        town.y
      ).map((m) => ({
        arrive: m.arrive,
        depart: m.depart,
        fx: m.fx,
        fy: m.fy,
        from: label(m.fx, m.fy),
        id: m.id,
        play: m.foeplay > 0,
        // Only those without a caudillo can be bought off.
        price: outsider(m.owner) ? this.tribute(town) : null,
        // A watchtower lets you count them on the road.
        size: town.levels[TOWER] ? sum(m.troops) + m.hero : null,
        town: town.id,
        user: this.player(m.owner)?.user ?? alias(m.owner),
        x: m.x,
        y: m.y,
      }))
    );
    const battles = this.rows<Battle>(
      "SELECT * FROM battle WHERE owner=?1 OR foeowner=?1 ORDER BY until",
      id
    ).map((b) => ({
      hero: b.hero,
      id: b.id,
      live: b.since > 0,
      place: this.fight(b).place,
      play: (b.owner === id ? b.play : b.foeplay) > 0,
      raid: outsider(b.owner) !== undefined,
      side: b.owner === id ? 0 : 1,
      troops: b.owner === id ? b.troops : null,
      until: b.until,
      user: this.player(b.owner)?.user ?? alias(b.owner),
      x: b.x,
      y: b.y,
    }));
    const reports = this.rows<{ at: number; data: string; id: number }>(
      "SELECT id, at, data, seen FROM report WHERE owner=? ORDER BY id DESC",
      id
    ).map(({ data, ...r }) => ({ ...r, ...JSON.parse(data) }));
    return {
      battles,
      deals: this.rows<Happening>(
        "SELECT * FROM happening WHERE kind='trato' AND owner=?",
        id
      ).map(({ id: key, level, terms, town, until, x, y }) => ({
        id: key,
        level,
        terms,
        town,
        until,
        x,
        y,
      })),
      boosts: player
        ? [0, 1, 2, 3, DRILL, ROADS].map((g) =>
            this.boost(player.leader.faction, g)
          )
        : [],
      hero: player && { healed: player.healed, home: player.home },
      map: withMap ? this.chart(now) : undefined,
      marches,
      now,
      prisa: this.haste,
      reach: this.reach(id),
      reports,
      shield: player?.shield ?? 0,
      threats,
      towns,
    };
  }

  /** The whole country in short rows. Everyone sees the same one. */
  private chart(now: number) {
    if (this.picture && now - this.picture.at < 60_000) {
      return this.picture.data;
    }
    const players = new Map(
      this.rows<Player>("SELECT * FROM player").map((p) => [p.id, p])
    );
    const data = {
      cleared: this.rows<{ x: number; y: number }>(
        "SELECT x, y FROM band WHERE until>?",
        now
      ).map(({ x, y }) => [x, y]),
      dry: this.rows<Happening>(
        "SELECT * FROM happening WHERE kind='sequia'"
      ).map(({ province: land, until }) => [land, until]),
      // id, column, row, city, faction, name, player, size, protected
      towns: this.rows<Town>("SELECT * FROM town").map((t) => {
        const owner = players.get(t.owner ?? "");
        return [
          t.id,
          t.x,
          t.y,
          t.city,
          owner?.leader.faction ?? -1,
          t.name,
          owner?.user ?? "",
          sum(t.levels),
          Number(owner !== undefined && owner.shield > now),
        ];
      }),
    };
    this.picture = { at: now, data };
    return data;
  }
}
