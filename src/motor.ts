import binary from "./dominios.wasm";

// The same Blood engine the browsers run. Here it prices the world and referees
// its battles, so nothing a browser says about them has to be believed.
const WORLD = 8192;
const AUX = 9600;
const GRID = 553_024;
const IDS = 9001;

type Call = (...values: number[]) => number;
const engine = () =>
  new WebAssembly.Instance(binary).exports as unknown as Record<
    string,
    Call
  > & {
    memory: WebAssembly.Memory;
  };

let shared: ReturnType<typeof engine> | undefined;
let page = 0;
export function rule(op: number, a = 0, b = 0, c = 0, d = 0, e = 0) {
  shared ??= engine();
  return shared.rule(op, a, b, c, d, e);
}

export type Order = [number, number[], number, number, number, number];
export type Turn = [number, Order][];
export type Troops = [number, number, number];
export interface Outcome {
  foe: Troops;
  foeHero: boolean;
  hero: boolean;
  left: Troops;
  won: boolean;
}
/** A battle nobody came to lead: strength on paper and three rolls of luck. */
export function reckon(setup: number[]): Outcome {
  shared ??= engine();
  page ||= shared.memory.grow(Math.ceil((AUX * 8) / 65_536)) * 65_536;
  const aux = new Float64Array(shared.memory.buffer, page, AUX);
  aux.set(setup, IDS);
  shared.reckon(page, AUX, Math.random(), Math.random(), Math.random());
  const [won, l, f, j, hero, fl, ff, fj, foeHero] = aux.subarray(IDS + 24);
  return {
    foe: [fl, ff, fj],
    foeHero: foeHero > 0,
    hero: hero > 0,
    left: [l, f, j],
    won: won > 0,
  };
}
export const TAKE = 8;
export const LEAVE = 9;
export const SURRENDER = 7;
export const command = (op: number): Order => [op, [], 0, 0, 0, 0];

const whole = (n: unknown, max: number): n is number =>
  Number.isInteger(n) && (n as number) >= 0 && (n as number) <= max;

/** Complete order from a browser, or null when any part is out of range. */
export function readOrder(value: unknown, last = SURRENDER): Order | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const [op, ids = [], target = 0, kind = 0, x = 0, z = 0] = value;
  if (
    !(
      whole(op, last) &&
      Array.isArray(ids) &&
      ids.length <= 248 &&
      ids.every((id) => whole(id, 6000)) &&
      whole(target, 6000) &&
      whole(kind, 14) &&
      Number.isFinite(x) &&
      Number.isFinite(z)
    )
  ) {
    return null;
  }
  return [op, ids, target, kind, x, z];
}

export class Field {
  readonly w: Float64Array;
  private readonly aux: Float64Array;
  private readonly at: number;
  private readonly blood = engine();

  constructor(setup: number[]) {
    const { memory } = this.blood;
    const bytes = (WORLD + AUX) * 8 + GRID * 2;
    this.at = memory.grow(Math.ceil(bytes / 65_536)) * 65_536;
    this.w = new Float64Array(memory.buffer, this.at, WORLD);
    this.aux = new Float64Array(memory.buffer, this.at + WORLD * 8, AUX);
    this.aux.set(setup, IDS);
    this.blood.deploy(this.at, WORLD, this.at + WORLD * 8, AUX);
  }

  get over() {
    return this.w[2] !== 0;
  }

  step() {
    const aux = this.at + WORLD * 8;
    this.blood.advance(this.at, WORLD, aux, AUX, aux + AUX * 8, GRID, 0.05);
  }

  /** One turn: the orders it carries and then two steps of the engine. */
  turn(orders: Turn) {
    for (const [team, [op, ids, target, kind, x, z]] of orders) {
      this.aux.set(ids, IDS);
      const aux = this.at + WORLD * 8;
      this.blood.issue(
        this.at,
        WORLD,
        aux,
        AUX,
        team,
        op,
        ids.length,
        target,
        kind,
        x,
        z
      );
    }
    this.step();
    this.step();
  }

  /** Lets the lieutenants in command finish on their own. */
  finish() {
    for (let n = 0; n < 9700 && !this.over; n++) {
      this.step();
    }
  }

  outcome(): Outcome {
    const count = (team: number, hero: boolean): Troops => [
      this.count(2, team),
      this.count(3, team),
      this.count(4, team) - Number(hero),
    ];
    const hero = this.leader(0);
    const foeHero = this.leader(1);
    return {
      foe: count(1, foeHero),
      foeHero,
      hero,
      left: count(0, hero),
      won: this.w[2] === 1,
    };
  }

  hash() {
    let h = 2_166_136_261;
    const { buffer, byteOffset } = this.w;
    for (const n of new Uint32Array(buffer, byteOffset, WORLD * 2)) {
      // biome-ignore lint/suspicious/noBitwiseOperators: FNV hash shared with the browser.
      h = Math.imul(h ^ n, 16_777_619);
    }
    // biome-ignore lint/suspicious/noBitwiseOperators: Unsigned like the browser's.
    return h >>> 0;
  }

  private count(kind: number, team: number) {
    return this.blood.command(this.at, WORLD, 12, kind, team, 0, 0);
  }

  private leader(team: number) {
    const generation = this.w[14 + 12 * team];
    for (let i = 32; generation && i < this.w[0]; i += 24) {
      if (this.w[i] === 4 && this.w[i + 19] === generation) {
        return this.w[i + 1] === team;
      }
    }
    return false;
  }
}
