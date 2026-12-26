import { createHash, randomBytes } from "node:crypto";
import type {
  D1Database,
  DurableObjectNamespace,
  ExecutionContext,
  RateLimit,
} from "@cloudflare/workers-types";
import { betterAuth } from "better-auth";
import { isAPIError } from "better-auth/api";
import { username } from "better-auth/plugins/username";

import engine from "./dominios.wasm?url&inline";
import { isStaff, knock, metrics, type Pulse, pulse, touch } from "./metricas";
import { Refusal, world } from "./mundo";

export interface Bindings {
  DOMINIOS_AUTH_SECRET: string;
  DOMINIOS_BATALLA: DurableObjectNamespace;
  DOMINIOS_DB: D1Database;
  DOMINIOS_JUEGO: RateLimit;
  DOMINIOS_LIMIT: RateLimit;
  DOMINIOS_MUNDO: DurableObjectNamespace;
  DOMINIOS_PRISA?: string;
  DOMINIOS_SALA: DurableObjectNamespace;
  DOMINIOS_SUERTE?: string;
}

const USER = /^[a-zA-Z0-9_]{3,20}$/;
const ORIGIN = "https://ataschz.me";
const MAX_BODY = 96 * 1024;
const ENTRY = new Set(["register", "login", "recover"]);
const PRIVATE = new Set([
  "session",
  "logout",
  "save",
  "load",
  "delete",
  "engine",
  "caudillo",
  "mundo",
  "pulso",
  "metricas",
  "respaldo",
]);
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function reply(data: unknown, status = 200, session?: Headers) {
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  for (const cookie of session?.getSetCookie() ?? []) {
    headers.append("set-cookie", cookie);
  }
  return Response.json(data, { headers, status });
}
const error = (message: string, status = 400) =>
  reply({ error: message }, status);
const limited = () => error("Demasiados intentos. Espera un minuto.", 429);
interface Command {
  caudillo?: Caudillo;
  caudilloRevision?: number;
  code?: string;
  name: string;
  order?: Record<string, unknown>;
  password?: string;
  pulse?: Pulse;
  revision?: number;
  save?: Snapshot;
}
interface Snapshot {
  ai: { aiTime: number; raid: number; round: number };
  civ: number;
  data: number[];
  enemy: number;
  map: number;
}
function validPassword(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length >= 15 &&
    value.length <= 128
  );
}
function inRange(n: number, max: number) {
  return Number.isInteger(n) && n >= 0 && n <= max;
}
function validSave(save: Snapshot | undefined): save is Snapshot {
  if (
    !(
      save &&
      inRange(save.civ, 4) &&
      inRange(save.enemy, 4) &&
      inRange(save.map, 3)
    )
  ) {
    return false;
  }
  const { data, ai } = save;
  if (
    !(
      Array.isArray(data) &&
      data.length === 8192 &&
      data.every(Number.isFinite) &&
      ai &&
      Number.isFinite(ai.raid) &&
      Number.isFinite(ai.aiTime) &&
      inRange(ai.round, 10_000_000)
    )
  ) {
    return false;
  }
  if (
    !inRange(data[0], 6000) ||
    data[0] < 944 ||
    (data[0] - 32) % 24 !== 0 ||
    data[2] !== 0 ||
    data[8] !== save.civ ||
    !inRange(data[13], 3) ||
    data[20] !== save.enemy
  ) {
    return false;
  }
  const validTarget = (id: number) =>
    id === 0 || (id >= 32 && id < data[0] && (id - 32) % 24 === 0);
  for (let i = 32; i < data[0]; i += 24) {
    if (
      !(
        inRange(data[i], 13) &&
        inRange(data[i + 1], 2) &&
        validTarget(data[i + 7]) &&
        validTarget(data[i + 23]) &&
        inRange(data[i + 12], 14)
      )
    ) {
      return false;
    }
  }
  for (let i = 6000; i + 8 <= data.length; i += 8) {
    if (
      data[i] > 0 &&
      !(validTarget(data[i + 1]) && validTarget(data[i + 6]))
    ) {
      return false;
    }
  }
  return true;
}

async function bodyOf(request: Request): Promise<Command | null> {
  const length = Number(request.headers.get("content-length"));
  if (!request.body || length > MAX_BODY) {
    return null;
  }
  try {
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.length;
      if (size > MAX_BODY) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    const body: Command = JSON.parse(text + decoder.decode());
    if (!body || typeof body.name !== "string" || !USER.test(body.name)) {
      return null;
    }
    return body;
  } catch {
    return null;
  }
}

function makeAuth(env: Bindings, reset: (token: string, id: string) => void) {
  return betterAuth({
    appName: "Dominios",
    baseURL: ORIGIN,
    basePath: "/api/dominios",
    secret: env.DOMINIOS_AUTH_SECRET,
    database: env.DOMINIOS_DB,
    plugins: [username({ maxUsernameLength: 20 })],
    user: { deleteUser: { enabled: true } },
    session: { expiresIn: 14 * 86_400, disableSessionRefresh: true },
    advanced: {
      cookiePrefix: "dominios",
      useSecureCookies: true,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "strict",
        path: "/api/dominios",
        secure: true,
      },
      ipAddress: { disableIpTracking: true },
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 15,
      maxPasswordLength: 128,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: ({ token, user }) => {
        reset(token, user.id);
        return Promise.resolve();
      },
    },
  });
}
type Auth = ReturnType<typeof makeAuth>;

/** Better Auth reads the whole schema of the database before its first answer.
 * It does so once, and everyone who comes later finds it ready. */
let ready: Auth | undefined;
async function sharedAuth(env: Bindings): Promise<Auth> {
  if (!ready) {
    const auth = makeAuth(env, () => undefined);
    // Kept only when finished: a request must not wait for the work of another.
    await auth.$context;
    ready = auth;
  }
  return ready;
}
interface Player {
  id: string;
  name: string;
}

async function profile(db: D1Database, user: Player, load = false) {
  const row = await db
    .prepare(
      "SELECT revision, snapshot, caudillo, caudillo_revision, EXISTS(SELECT 1 FROM staff WHERE staff.user_id=player.user_id) AS staff FROM player WHERE user_id = ?"
    )
    .bind(user.id)
    .first<{
      revision: number;
      snapshot: string | null;
      caudillo: string | null;
      caudillo_revision: number;
      staff: number;
    }>();
  const save: Snapshot | null = row?.snapshot ? JSON.parse(row.snapshot) : null;
  return {
    user: user.name,
    revision: row?.revision ?? 0,
    caudillo: row?.caudillo ? JSON.parse(row.caudillo) : null,
    caudilloRevision: row?.caudillo_revision ?? 0,
    saved: save
      ? { civ: save.civ, map: save.map, seconds: save.data[1] }
      : null,
    save: load ? save : undefined,
    // Whoever runs the game also sees its numbers.
    staff: row?.staff ? true : undefined,
  };
}

// Recovery is a one-time offline code. Only Better Auth changes credentials
// and revokes sessions. No reset token or session token is returned as JSON.
async function enter(
  env: Bindings,
  action: string,
  input: Command,
  headers: Headers
) {
  const { name, password } = input;
  if (!validPassword(password)) {
    return error("Usa una contraseña de 15 a 128 caracteres.");
  }
  const normalized = name.toLowerCase();
  const attempt = await env.DOMINIOS_LIMIT.limit({
    key: `account:${normalized}`,
  });
  if (!attempt.success) {
    return limited();
  }
  // Better Auth requires an email identifier. Users only supply a username.
  const email = `${normalized}@players.invalid`;
  let resetToken = "";
  let resetUser = "";
  const { api } = makeAuth(env, (token, id) => {
    resetUser = id;
    resetToken = token;
  });
  const db = env.DOMINIOS_DB;
  if (action === "recover") {
    if (typeof input.code !== "string") {
      return error("Falta el código de recuperación.");
    }
    const previous = digest(input.code);
    const claim = randomBytes(32).toString("hex");
    const claimed = await db
      .prepare(
        'UPDATE player SET recovery_hash=? WHERE recovery_hash=? AND user_id=(SELECT id FROM "user" WHERE username=?) RETURNING user_id'
      )
      .bind(claim, previous, normalized)
      .first<{ user_id: string }>();
    if (!claimed) {
      return error("Nombre o código incorrecto.", 403);
    }
    try {
      await api.requestPasswordReset({ body: { email }, headers });
      if (!resetToken || resetUser !== claimed.user_id) {
        throw new Error("Reset unavailable");
      }
      await api.resetPassword({
        body: { token: resetToken, newPassword: password },
        headers,
      });
    } catch (cause) {
      await db
        .prepare(
          "UPDATE player SET recovery_hash=? WHERE user_id=? AND recovery_hash=?"
        )
        .bind(previous, claimed.user_id, claim)
        .run();
      throw cause;
    }
  }
  const result =
    action === "register"
      ? await api.signUpEmail({
          body: { name, email, username: normalized, password },
          headers,
          returnHeaders: true,
        })
      : await api.signInUsername({
          body: { username: normalized, password },
          headers,
          returnHeaders: true,
        });
  const user = result.response.user;
  let recoveryCode: string | undefined;
  if (action !== "login") {
    recoveryCode = randomBytes(20).toString("hex");
    await db
      .prepare(
        "INSERT INTO player (user_id,recovery_hash) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET recovery_hash=excluded.recovery_hash"
      )
      .bind(user.id, digest(recoveryCode))
      .run();
  }
  return reply(
    { ...(await profile(db, user)), recoveryCode },
    200,
    result.headers
  );
}

async function saveGame(db: D1Database, input: Command, user: Player) {
  if (
    !(
      validSave(input.save) &&
      typeof input.revision === "number" &&
      Number.isSafeInteger(input.revision)
    )
  ) {
    return error("Partida incompatible.");
  }
  const { map, civ, enemy, ai, data } = input.save;
  const snapshot = JSON.stringify({
    map,
    civ,
    enemy,
    data,
    ai: { aiTime: ai.aiTime, raid: ai.raid, round: ai.round },
  });
  const row = await db
    .prepare(
      "UPDATE player SET revision=revision+1,snapshot=? WHERE user_id=? AND revision=? RETURNING revision"
    )
    .bind(snapshot, user.id, input.revision)
    .first<{ revision: number }>();
  if (!row) {
    return error(
      "Hay una partida más reciente. Actualiza el perfil antes de guardar.",
      409
    );
  }
  return reply(await profile(db, user));
}

interface Caudillo {
  emblem: number;
  faction: number;
  first: string;
  last: string;
  portrait: number;
  skill: number;
  story: string;
}

const PERSONAL_NAME = /^\p{L}[\p{L}\p{M} '’.-]{0,27}$/u;
function readLeader(value?: Caudillo): Caudillo | null {
  if (
    !value ||
    typeof value.first !== "string" ||
    typeof value.last !== "string" ||
    typeof value.story !== "string"
  ) {
    return null;
  }
  const first = value.first.trim().normalize("NFC");
  const last = value.last.trim().normalize("NFC");
  const story = value.story.trim().normalize("NFC");
  const { faction, portrait, emblem, skill } = value;
  if (
    !(
      PERSONAL_NAME.test(first) &&
      PERSONAL_NAME.test(last) &&
      story.length <= 280 &&
      inRange(faction, 4) &&
      inRange(portrait, 7) &&
      inRange(emblem, 3) &&
      inRange(skill, 3) &&
      skill > 0
    )
  ) {
    return null;
  }
  return { first, last, story, faction, portrait, emblem, skill };
}

async function saveLeader(db: D1Database, input: Command, user: Player) {
  const leader = readLeader(input.caudillo);
  const revision = input.caudilloRevision;
  if (
    !leader ||
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  ) {
    return error(
      "Revisá los datos del caudillo. Usá letras para el nombre y el apellido."
    );
  }
  const row = await db
    .prepare(
      "UPDATE player SET caudillo=?, caudillo_revision=caudillo_revision+1 WHERE user_id=? AND caudillo_revision=? RETURNING caudillo_revision"
    )
    .bind(JSON.stringify(leader), user.id, revision)
    .first();
  if (!row) {
    return error(
      "El caudillo cambió en otra sesión. Recargá la página para ver los cambios.",
      409
    );
  }
  return reply(await profile(db, user));
}

async function seatOf(db: D1Database, user: Player) {
  const { caudillo } = await profile(db, user);
  if (!caudillo) {
    return null;
  }
  const { story: _, ...leader } = caudillo;
  return { caudillo: leader, id: user.id, user: user.name };
}

async function playWorld(env: Bindings, input: Command, user: Player) {
  const seat = await seatOf(env.DOMINIOS_DB, user);
  if (!(seat && input.order && typeof input.order === "object")) {
    return error("Creá tu caudillo para entrar al mundo.");
  }
  try {
    const state = await world<object>(env, "orden", {
      order: input.order,
      seat,
    });
    return reply({ ...state, user: user.name });
  } catch (cause) {
    if (cause instanceof Refusal) {
      return error(cause.message, 409);
    }
    throw cause;
  }
}

async function leaveAccount(
  env: Bindings,
  auth: Auth,
  action: string,
  input: Command,
  headers: Headers,
  id: string
) {
  if (action === "logout") {
    const out = await auth.api.signOut({ headers, returnHeaders: true });
    return reply({ user: null }, 200, out.headers);
  }
  if (!validPassword(input.password)) {
    return error("Introduce tu contraseña.", 403);
  }
  const gone = await auth.api.deleteUser({
    body: { password: input.password },
    headers,
    returnHeaders: true,
  });
  await world(env, "olvidar", { id });
  return reply({ user: null }, 200, gone.headers);
}

/** Nobody else learns that this exists. */
async function forStaff(
  env: Bindings,
  action: string,
  user: { id: string; name: string }
) {
  if (!(await isStaff(env.DOMINIOS_DB, user.id))) {
    return error("Ruta desconocida.", 404);
  }
  const data =
    action === "metricas"
      ? await metrics(env)
      : await world<object>(env, "respaldo", {});
  return reply({ ...data, user: user.name });
}

async function authenticated(
  env: Bindings,
  action: string,
  input: Command,
  headers: Headers,
  ctx: ExecutionContext
) {
  const auth = await sharedAuth(env);
  const session = await auth.api.getSession({ headers });
  if (!session) {
    return action === "session"
      ? reply({ user: null })
      : error("La sesión ha caducado. Vuelve a entrar.", 401);
  }
  const { user } = session;
  if (action !== "session" && user.name !== input.name) {
    return error("La cuenta ha cambiado. Recarga la página.", 409);
  }
  const { DOMINIOS_DB: db } = env;
  const agent = headers.get("user-agent");
  if (action === "pulso") {
    await pulse(db, input.pulse, agent);
    return reply({ user: user.name });
  }
  if (action === "metricas" || action === "respaldo") {
    return forStaff(env, action, user);
  }
  if (action === "session" || action === "mundo") {
    // Counting visits never delays nor breaks the game.
    ctx.waitUntil(
      touch(db, user.id, agent, input.order?.op).catch(() => undefined)
    );
  }
  if (action === "engine") {
    const bytes = Uint8Array.from(atob(engine.split(",")[1]), (c) =>
      c.charCodeAt(0)
    );
    return new Response(bytes, {
      headers: {
        "Content-Type": "application/wasm",
        "Cache-Control": "private, no-store",
        "Cross-Origin-Resource-Policy": "same-origin",
      },
    });
  }
  if (action === "delete" || action === "logout") {
    return leaveAccount(env, auth, action, input, headers, user.id);
  }
  if (action === "mundo") {
    return playWorld(env, input, user);
  }
  if (action === "caudillo") {
    const { faction } = await world<{ faction: number | null }>(
      env,
      "faccion",
      { id: user.id }
    );
    if (faction !== null && input.caudillo?.faction !== faction) {
      return error(
        "Tu caudillo ya gobierna un asentamiento y no puede cambiar de facción.",
        409
      );
    }
    return saveLeader(env.DOMINIOS_DB, input, user);
  }
  if (action === "save") {
    return saveGame(env.DOMINIOS_DB, input, user);
  }
  return reply(await profile(env.DOMINIOS_DB, user, action === "load"));
}

const CODE = /^[A-HJ-NP-Z2-9]{5}$/;
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const VERSION = /^[0-9a-f]{16}$/;

// Both kinds of match start the same way: a page of this site, a session and a
// leader taken from the account, never from the browser.
async function greet(request: Request, env: Bindings, url: URL) {
  const { headers } = request;
  if (
    headers.get("upgrade") !== "websocket" ||
    url.origin !== ORIGIN ||
    headers.get("origin") !== ORIGIN
  ) {
    return error("Solicitud no permitida.", 403);
  }
  const key = `ip:${headers.get("cf-connecting-ip") ?? "local"}`;
  if (!(await env.DOMINIOS_LIMIT.limit({ key })).success) {
    return limited();
  }
  const auth = await sharedAuth(env);
  const session = await auth.api.getSession({ headers });
  if (!session) {
    return error("La sesión ha caducado. Vuelve a entrar.", 401);
  }
  const seat = await seatOf(env.DOMINIOS_DB, session.user);
  const version = url.searchParams.get("version") ?? "";
  return seat && VERSION.test(version)
    ? { seat, version }
    : error("Sala inválida.");
}
function connect(
  rooms: DurableObjectNamespace,
  room: string,
  query: Record<string, string>,
  seat: unknown
) {
  return rooms
    .get(rooms.idFromName(room))
    .fetch(`${ORIGIN}/?${new URLSearchParams(query)}`, {
      headers: {
        upgrade: "websocket",
        "x-seat": encodeURIComponent(JSON.stringify(seat)),
      },
    }) as unknown as Promise<Response>;
}

async function enterRoom(request: Request, env: Bindings, url: URL) {
  const guest = await greet(request, env, url);
  if (guest instanceof Response) {
    return guest;
  }
  const map = Number(url.searchParams.get("mapa") ?? 0);
  let code = url.searchParams.get("codigo");
  const fresh = code === null;
  code ??= Array.from(randomBytes(5), (n) => LETTERS[n % 32]).join("");
  if (!(CODE.test(code) && inRange(map, 3))) {
    return error("Sala inválida.");
  }
  return connect(
    env.DOMINIOS_SALA,
    code,
    {
      codigo: code,
      desde: String(Number(url.searchParams.get("desde")) || 0),
      mapa: String(map),
      version: guest.version,
      ...(fresh && { nueva: "1" }),
    },
    guest.seat
  );
}

// The world says who may fight and with what. The room then runs the battle.
async function enterBattle(request: Request, env: Bindings, url: URL) {
  const guest = await greet(request, env, url);
  if (guest instanceof Response) {
    return guest;
  }
  try {
    const id = url.searchParams.get("id") ?? "";
    const place = await world<{ fight: { id: string } }>(env, "entrar", {
      id,
      seat: guest.seat,
    });
    return await connect(
      env.DOMINIOS_BATALLA,
      place.fight.id,
      {
        desde: String(Number(url.searchParams.get("desde")) || 0),
        version: guest.version,
      },
      place
    );
  } catch (cause) {
    if (cause instanceof Refusal) {
      return error(cause.message, 409);
    }
    throw cause;
  }
}

/** Counts a visit without a session, unless somebody insists too much. */
async function welcome(env: Bindings, headers: Headers) {
  const key = `puerta:${headers.get("cf-connecting-ip") ?? "local"}`;
  if ((await env.DOMINIOS_LIMIT.limit({ key })).success) {
    await knock(env.DOMINIOS_DB);
  }
}

export async function accounts(
  request: Request,
  env: Bindings,
  ctx: ExecutionContext
) {
  const url = new URL(request.url);
  const action = url.pathname.slice("/api/dominios/".length);
  if (action === "duelo") {
    return enterRoom(request, env, url);
  }
  if (action === "batalla") {
    return enterBattle(request, env, url);
  }
  if (!(ENTRY.has(action) || PRIVATE.has(action))) {
    return error("Ruta desconocida.", 404);
  }
  if (
    request.method !== "POST" ||
    url.origin !== ORIGIN ||
    request.headers.get("origin") !== ORIGIN ||
    !request.headers.get("content-type")?.startsWith("application/json")
  ) {
    return error("Solicitud no permitida.", 403);
  }
  const { headers } = request;
  if (
    action === "session" &&
    !headers.get("cookie")?.includes("dominios.session_token=")
  ) {
    ctx.waitUntil(welcome(env, headers).catch(() => undefined));
    return reply({ user: null });
  }
  const key = `ip:${headers.get("cf-connecting-ip") ?? "local"}`;
  // Ruling a province takes more calls than signing in.
  const limit = action === "mundo" ? env.DOMINIOS_JUEGO : env.DOMINIOS_LIMIT;
  if (!(await limit.limit({ key })).success) {
    return limited();
  }
  const body = action === "session" ? { name: "" } : await bodyOf(request);
  if (!body) {
    return error("Usa de 3 a 20 letras, números o guiones bajos.");
  }
  try {
    return ENTRY.has(action)
      ? await enter(env, action, body, headers)
      : await authenticated(env, action, body, headers, ctx);
  } catch (e) {
    if (isAPIError(e)) {
      if (action === "register") {
        return error("No se pudo registrar ese nombre. Prueba con otro.", 409);
      }
      return error("Comprueba el nombre de jugador y la contraseña.", 403);
    }
    return error(
      "Servicio de cuentas no disponible. Inténtalo más tarde.",
      503
    );
  }
}
