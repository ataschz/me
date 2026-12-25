import type { DurableObjectState, WebSocket } from "@cloudflare/workers-types";

declare const WebSocketPair: new () => { 0: WebSocket; 1: WebSocket };

// One room per match. The browsers simulate, the room only orders their
// commands in turns, keeps the log and watches who is still there.
const TURN = 100;
const AWAY = 90_000;
const SILENCE = 25_000;
const WAITING = 30 * 60_000;
const LONGEST = 3 * 3_600_000;
const EMPTY = 10 * 60_000;
const SAVE_EVERY = 50;
const PER_TURN = 20;
const SURRENDER = 7;

type Order = [number, number[], number, number, number, number];
type Turn = [number, Order][];
interface Seat {
  caudillo: Record<string, unknown>;
  id: string;
  user: string;
}
interface Room {
  away: [number, number];
  code: string;
  map: number;
  over: boolean;
  players: Seat[];
  started: boolean;
  turn: number;
  version: string;
}
interface Badge {
  ready: boolean;
  team: number;
}

function readOrder(value: unknown): Order | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const [op, ids = [], target = 0, kind = 0, x = 0, z = 0] = value;
  const whole = (n: unknown, max: number) =>
    Number.isInteger(n) && (n as number) >= 0 && (n as number) <= max;
  if (
    !(
      whole(op, SURRENDER) &&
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

const key = (turn: number) => `t${String(turn).padStart(7, "0")}`;

export class Sala {
  private readonly ctx: DurableObjectState;
  private room: Room | undefined;
  private log: [number, Turn][] = [];
  private pending: Turn = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly heard = new Map<WebSocket, number>();
  private readonly hashes = new Map<number, [number, number]>();

  constructor(ctx: DurableObjectState) {
    this.ctx = ctx;
    ctx.blockConcurrencyWhile(async () => {
      this.room = await ctx.storage.get<Room>("room");
      const turns = await ctx.storage.list<Turn>({ prefix: "t" });
      this.log = [...turns].map(([k, turn]) => [Number(k.slice(1)), turn]);
      if (this.room) {
        this.room.turn = Math.max(this.room.turn, this.log.at(-1)?.[0] ?? 0);
      }
    });
  }

  fetch(request: Request): Response {
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    this.enter(pair[1], request);
    return new Response(null, {
      status: 101,
      webSocket: pair[0],
    } as unknown as ResponseInit);
  }

  private enter(socket: WebSocket, request: Request) {
    const query = new URL(request.url).searchParams;
    const seat: Seat = JSON.parse(
      decodeURIComponent(request.headers.get("x-seat") ?? "null")
    );
    const version = query.get("version") ?? "";
    if (query.get("nueva")) {
      if (this.room) {
        return this.refuse(socket, "No se pudo crear la sala. Probá de nuevo.");
      }
      this.room = {
        away: [0, 0],
        code: query.get("codigo") ?? "",
        map: Number(query.get("mapa")),
        over: false,
        players: [],
        started: false,
        turn: 0,
        version,
      };
    }
    const { room } = this;
    if (!room) {
      return this.refuse(socket, "Esa sala no existe o ya terminó.");
    }
    if (room.version !== version) {
      return this.refuse(
        socket,
        "Hay una versión nueva del juego. Recarguen la página y creen otra sala."
      );
    }
    let team = room.players.findIndex((p) => p.id === seat.id);
    if (team < 0 && room.players.length === 2) {
      return this.refuse(socket, "Esa sala ya está completa.");
    }
    if (team < 0) {
      team = room.players.push(seat) - 1;
    }
    for (const other of this.seated(team)) {
      this.refuse(other, "Abriste esta partida en otra pestaña.");
    }
    socket.serializeAttachment({ ready: false, team } satisfies Badge);
    this.heard.set(socket, Date.now());
    if (room.players.length === 2) {
      this.join(room, socket, Number(query.get("desde")));
    } else {
      this.ctx.storage.setAlarm(Date.now() + WAITING);
      this.send(socket, { t: "sala", code: room.code });
    }
    this.save();
  }

  private join(room: Room, socket: WebSocket, seen: number) {
    // After a restart the players may remember empty turns the room lost.
    if (seen > room.turn && seen <= room.turn + 2 * SAVE_EVERY) {
      room.turn = seen;
    }
    const first = !room.started;
    room.started = true;
    this.ctx.storage.setAlarm(Date.now() + LONGEST);
    for (const s of first ? this.sockets() : [socket]) {
      this.begin(s, s === socket ? seen : 0);
    }
  }

  webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
    const { room } = this;
    const badge = this.badge(socket);
    if (!(room?.started && badge) || typeof data !== "string") {
      return;
    }
    if (data.length > 4096) {
      return;
    }
    this.heard.set(socket, Date.now());
    let message: { c?: unknown; h?: unknown; n?: unknown; t?: unknown };
    try {
      message = JSON.parse(data) ?? {};
    } catch {
      return;
    }
    const { team } = badge;
    if (message.t === "listo") {
      socket.serializeAttachment({ ready: true, team } satisfies Badge);
      if (!room.over) {
        this.run();
      }
    } else if (message.t === "o") {
      const order = readOrder(message.c);
      const queued = this.pending.filter(([owner]) => owner === team).length;
      if (order?.[0] === SURRENDER) {
        this.surrender(team);
      } else if (order && queued < PER_TURN) {
        this.pending.push([team, order]);
      }
    } else if (message.t === "h") {
      this.compare(team, Number(message.n), Number(message.h));
    } else if (message.t === "adios") {
      this.surrender(team);
    }
  }

  webSocketClose(socket: WebSocket) {
    socket.close(1000);
    this.gone(socket);
  }

  webSocketError(socket: WebSocket) {
    this.gone(socket);
  }

  async alarm() {
    for (const socket of this.sockets()) {
      this.refuse(socket, "La sala se cerró.");
    }
    await this.erase();
  }

  private gone(socket: WebSocket) {
    this.heard.delete(socket);
    const { room } = this;
    const left = this.sockets().filter((s) => s !== socket);
    if (!room || left.length > 0) {
      return;
    }
    this.stop();
    this.save();
    this.ctx.storage.setAlarm(Date.now() + EMPTY);
  }

  private begin(socket: WebSocket, seen: number) {
    const { room } = this;
    if (!room) {
      return;
    }
    this.send(socket, {
      t: "inicio",
      code: room.code,
      log: this.log.filter(([n]) => n > seen),
      map: room.map,
      players: room.players.map(({ user, caudillo }) => ({ user, caudillo })),
      team: this.badge(socket)?.team,
      turn: room.turn,
    });
  }

  private run() {
    if (this.here(0) && this.here(1)) {
      this.broadcast({ t: "sigue" });
    }
    this.timer ??= setInterval(() => this.tick(), TURN);
  }

  private stop() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private tick() {
    const { room } = this;
    if (!room || room.over) {
      return this.stop();
    }
    const here = [this.here(0), this.here(1)];
    if (here[0] && here[1]) {
      return this.advance();
    }
    if (!(here[0] || here[1])) {
      return this.stop();
    }
    const team = here[0] ? 1 : 0;
    const before = Math.ceil((AWAY - room.away[team]) / 1000);
    room.away[team] += TURN;
    const left = Math.ceil((AWAY - room.away[team]) / 1000);
    if (left <= 0) {
      this.surrender(team);
    } else if (left !== before) {
      this.broadcast({ t: "espera", left });
    }
  }

  private advance() {
    const { room, pending } = this;
    if (!room) {
      return;
    }
    room.turn += 1;
    this.pending = [];
    if (pending.length > 0) {
      // Outgoing messages wait until this write is safe.
      this.ctx.storage.put(key(room.turn), pending);
      this.log.push([room.turn, pending]);
      if (pending.some(([, [op]]) => op === SURRENDER)) {
        room.over = true;
        this.save();
        this.stop();
      }
    }
    if (room.turn % SAVE_EVERY === 0) {
      this.save();
    }
    this.broadcast(pending.length > 0 ? [room.turn, pending] : [room.turn]);
  }

  private surrender(team: number) {
    if (this.room && !this.room.over) {
      this.pending.push([team, [SURRENDER, [], 0, 0, 0, 0]]);
      // A second turn lets browsers that keep one in reserve reach this one.
      this.advance();
      this.pending = [];
      this.advance();
    }
  }

  private compare(team: number, turn: number, hash: number) {
    if (!(Number.isInteger(turn) && Number.isInteger(hash))) {
      return;
    }
    const pair = this.hashes.get(turn) ?? [-1, -1];
    pair[team] = hash;
    this.hashes.set(turn, pair);
    if (this.hashes.size > 20) {
      this.hashes.delete(this.hashes.keys().next().value ?? 0);
    }
    if (pair[0] >= 0 && pair[1] >= 0) {
      this.hashes.delete(turn);
      if (pair[0] !== pair[1]) {
        for (const socket of this.sockets()) {
          this.refuse(
            socket,
            "Los dos juegos dejaron de coincidir. La partida quedó anulada."
          );
        }
        this.erase();
      }
    }
  }

  private here(team: number) {
    return this.seated(team).some((socket) => {
      // A room that slept while waiting has not heard anyone yet.
      const heard = this.heard.get(socket) ?? Date.now();
      this.heard.set(socket, heard);
      if (Date.now() - heard > SILENCE) {
        socket.close(1000);
        this.heard.delete(socket);
        socket.serializeAttachment(null);
        return false;
      }
      return this.badge(socket)?.ready;
    });
  }

  private badge(socket: WebSocket) {
    return socket.deserializeAttachment() as Badge | null;
  }

  private sockets() {
    return this.ctx.getWebSockets().filter((s) => this.badge(s));
  }

  private seated(team: number) {
    return this.sockets().filter((s) => this.badge(s)?.team === team);
  }

  private send(socket: WebSocket, message: unknown) {
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // Already closing. Its close event settles the seat.
    }
  }

  private broadcast(message: unknown) {
    for (const socket of this.sockets()) {
      this.send(socket, message);
    }
  }

  private refuse(socket: WebSocket, text: string) {
    this.send(socket, { t: "fin", text });
    socket.serializeAttachment(null);
    this.heard.delete(socket);
    socket.close(1000);
  }

  private save() {
    if (this.room) {
      this.ctx.storage.put("room", this.room);
    }
  }

  private async erase() {
    this.stop();
    this.room = undefined;
    this.log = [];
    this.pending = [];
    this.hashes.clear();
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
}
