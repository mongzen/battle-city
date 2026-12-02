/* =====================================================================
 *  Room: one table. lobby -> playing -> ended (-> lobby on rematch) -> closed.
 *  Holds the members (people and bots), the host, ready flags, the countdown,
 *  the running Match, reconnect windows and the result.
 *
 *  Three ways a room starts its match:
 *   - host room   (Create Room): the host presses Start when everyone is ready
 *   - quick room  (Quick Play):  starts by itself when full, or LOBBY_WAIT after MIN_PLAYERS people, bots fill the rest
 *   - platform    (NAKALITE):    seats = the platform roster; starts when all are in, or after PLATFORM_WAIT with bots
 * ===================================================================== */
import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  ENDED_KEEP, LOBBY_MAX_WAIT, LOBBY_WAIT, MAX_PLAYERS, MIN_PLAYERS, NAME_MAX, PLATFORM_WAIT, PLAYER, RECONNECT_GRACE, SNAPSHOT_EVERY, STAGES,
} from '../shared/constants.ts';
import { Match, type Dir } from '../shared/rules.ts';
import { encodeSnapshot, encodeTerrain } from '../shared/encode.ts';
import { cleanName, isInt, type ClientMsg, type PlayerInfo, type ResultRow, type RoomOpts, type RoomState, type SeatInfo, type ServerMsg } from '../shared/protocol.ts';
import { Bot } from './bot.ts';
import type { PlatformAdapter, RosterEntry } from './platform/adapter.ts';

export type RoomKind = 'host' | 'quick' | 'platform';

export interface Member {
  id: number;
  name: string;
  avatar: number;
  ready: boolean;
  bot: boolean;
  ws: WebSocket | null;
  token: string;
  playerId: string;
  joinedAt: number;
  droppedAt: number; // 0 = online (or a bot)
  ip: string;
}

const BOT_NAMES = ['Rivet', 'Sprocket', 'Bolt', 'Gauge', 'Piston', 'Flint'];
const rng = () => crypto.randomInt(0x7fffffff) / 0x7fffffff;

export const defaultOpts = (): RoomOpts => ({ pub: true, seats: 4, stages: 3, first: -1 });

export function validOpts(o: unknown): RoomOpts | null {
  if (!o || typeof o !== 'object') return null;
  const v = o as Record<string, unknown>;
  if (typeof v.pub !== 'boolean' || !isInt(v.seats, MIN_PLAYERS, MAX_PLAYERS) || !isInt(v.stages, 1, STAGES.length) || !isInt(v.first, -1, STAGES.length - 1)) return null;
  return { pub: v.pub, seats: v.seats, stages: v.stages, first: v.first };
}

export class Room {
  state: RoomState = 'lobby';
  members: Member[] = [];
  host = -1;
  closed = false;
  private nextMemberId = 1;
  private lastActivity = Date.now();
  private startsAt = 0; // countdown end (ms), 0 = no countdown
  private firstJoinAt = 0;
  private endedAt = 0;

  // match
  match: Match | null = null;
  private seats: SeatInfo[] = [];
  private seatMember: number[] = []; // seat -> member id
  private bots = new Map<number, Bot>(); // seat -> bot brain
  private sentTerrain = 0;
  private tc: number[] = [];
  private ev: ReturnType<Match['takeEvents']> = [];
  private matchStartedAt = 0;
  private stagesCleared = 0;
  private lastResult: Extract<ServerMsg, { t: 'end' }> | null = null;

  constructor(
    readonly code: string,
    readonly kind: RoomKind,
    public opts: RoomOpts,
    private adapter: PlatformAdapter,
    /** Platform rooms: who may sit, in seat order. */
    readonly roster: RosterEntry[] | null = null,
  ) {
    if (roster) this.opts = { ...opts, pub: false, seats: Math.max(MIN_PLAYERS, Math.min(MAX_PLAYERS, roster.length)) };
  }

  /* ---------- members ---------- */
  get humans() { return this.members.filter((m) => !m.bot); }
  get onlineHumans() { return this.humans.filter((m) => m.droppedAt === 0); }
  get full() { return this.members.length >= this.opts.seats; }
  get joinable() { return !this.closed && this.state === 'lobby' && !this.full; }
  member(id: number) { return this.members.find((m) => m.id === id); }
  byToken(token: string) { return this.members.find((m) => !m.bot && m.token === token); }
  byPlayerId(playerId: string) { return this.members.find((m) => !m.bot && m.playerId === playerId); }

  addHuman(ws: WebSocket, name: string, avatar: number, playerId: string, ip: string): Member {
    const m: Member = {
      id: this.nextMemberId++, name, avatar, ready: false, bot: false, ws,
      token: crypto.randomBytes(16).toString('hex'), playerId, joinedAt: Date.now(), droppedAt: 0, ip,
    };
    this.members.push(m);
    if (this.roster) m.ready = true; // platform rooms start by themselves
    if (!this.firstJoinAt) this.firstJoinAt = Date.now();
    if (this.host === -1 || !this.member(this.host) || this.member(this.host)!.bot) this.host = m.id;
    this.touch();
    this.send(m, { t: 'welcome', you: m.id, token: m.token, code: this.code, platform: this.kind === 'platform' });
    this.broadcastRoom();
    if (this.state === 'playing') this.sendMatchStart(m);
    if (this.state === 'ended' && this.lastResult) this.send(m, this.lastResult);
    return m;
  }

  /**
   * Platform: a roster player arrives after the match started without them. They take over
   * the seat the bot was keeping for them and play on, ranked normally.
   */
  claimSeat(playerId: string, ws: WebSocket, name: string): Member | null {
    const b = this.members.find((x) => x.bot && x.playerId === playerId);
    if (!b) return null;
    b.bot = false;
    b.name = name;
    b.token = crypto.randomBytes(16).toString('hex');
    b.joinedAt = Date.now();
    const seat = this.seatMember.indexOf(b.id);
    if (seat >= 0 && this.match) {
      this.match.players[seat].forfeit = false;
      this.seats[seat] = { ...this.seats[seat], bot: false, name };
      this.match.players[seat].name = name;
    }
    if (this.host === -1) this.host = b.id;
    this.resume(b, ws);
    for (const x of this.humans) if (x !== b && this.state === 'playing') this.sendMatchStart(x);
    return b;
  }

  /** A dropped player is back on a new socket. */
  resume(m: Member, ws: WebSocket) {
    if (m.ws && m.ws !== ws) m.ws.close(4000, 'replaced');
    m.ws = ws;
    m.droppedAt = 0;
    this.touch();
    this.send(m, { t: 'welcome', you: m.id, token: m.token, code: this.code, platform: this.kind === 'platform' });
    this.broadcastRoom();
    if (this.state === 'playing') this.sendMatchStart(m);
    if (this.state === 'ended' && this.lastResult) this.send(m, this.lastResult);
  }

  /** The socket closed. The seat is kept for RECONNECT_GRACE seconds; a bot drives meanwhile. */
  dropped(m: Member) {
    m.ws = null;
    m.droppedAt = Date.now();
    this.broadcastRoom();
  }

  /** Gone for good (Leave button, kicked, or the grace ran out). */
  remove(m: Member, why: 'leave' | 'kick' | 'timeout') {
    if (why === 'kick') this.send(m, { t: 'kicked' });
    if (m.ws && why !== 'timeout') { const ws = m.ws; m.ws = null; ws.close(1000, why); }
    if (this.state === 'playing' && this.match) {
      const seat = this.seatMember.indexOf(m.id);
      if (seat >= 0) {
        // The tank stays in the fight with a bot, but the player is ranked last.
        this.match.players[seat].forfeit = true;
        this.bots.set(seat, this.bots.get(seat) ?? new Bot(seat));
        m.droppedAt = m.droppedAt || Date.now();
        m.ws = null;
        // Keep the member record (it is in the result) but mark them unable to resume.
        m.token = '';
        this.broadcastRoom();
        return;
      }
    }
    this.members = this.members.filter((x) => x !== m);
    if (this.host === m.id) this.migrateHost();
    this.touch();
    this.broadcastRoom();
  }

  private migrateHost() {
    const next = this.onlineHumans.filter((m) => m.token).sort((a, b) => a.joinedAt - b.joinedAt)[0];
    this.host = next ? next.id : -1;
  }

  private addBot(playerId = '', name?: string) {
    const used = new Set(this.members.map((m) => m.name));
    const free = BOT_NAMES.filter((n) => !used.has(n));
    const m: Member = {
      id: this.nextMemberId++, name: name ?? (free[0] ?? `Bot${this.nextMemberId}`), avatar: crypto.randomInt(PLAYER.colors.length),
      ready: true, bot: true, ws: null, token: '', playerId, joinedAt: Date.now(), droppedAt: 0, ip: '',
    };
    this.members.push(m);
    return m;
  }

  private touch() { this.lastActivity = Date.now(); }

  /* ---------- messages ---------- */
  handle(m: Member, msg: ClientMsg) {
    switch (msg.t) {
      case 'ready':
        if (this.state === 'lobby' && typeof msg.v === 'boolean') { m.ready = msg.v; this.touch(); this.broadcastRoom(); }
        break;
      case 'avatar':
        if (this.state === 'lobby' && isInt(msg.v, 0, PLAYER.colors.length - 1)) { m.avatar = msg.v; this.broadcastRoom(); }
        break;
      case 'host':
        this.hostAction(m, msg);
        break;
      case 'leave':
        this.remove(m, 'leave');
        break;
      case 'rematch':
        if (this.state === 'ended' && this.kind !== 'platform' && (m.id === this.host || this.kind === 'quick')) this.backToLobby();
        break;
      case 'chat':
        if (isInt(msg.e, 0, 5)) this.broadcast({ t: 'chat', id: m.id, e: msg.e });
        break;
      case 'in': {
        if (this.state !== 'playing' || !this.match) return;
        const seat = this.seatMember.indexOf(m.id);
        if (seat < 0 || !isInt(msg.d, -1, 3) || (msg.f !== 0 && msg.f !== 1)) return;
        if (this.match.players[seat].forfeit) return;
        this.match.setInput(seat, { dir: msg.d as Dir | -1, fire: msg.f === 1 });
        break;
      }
    }
  }

  private hostAction(m: Member, msg: Extract<ClientMsg, { t: 'host' }>) {
    if (m.id !== this.host || this.state !== 'lobby' || this.kind === 'platform') return this.send(m, { t: 'error', msg: 'Only the host can do that.' });
    switch (msg.a) {
      case 'start': {
        if (this.members.length < MIN_PLAYERS) return this.send(m, { t: 'error', msg: `Need at least ${MIN_PLAYERS} tanks. Add a bot or wait for a friend.` });
        const waiting = this.members.filter((x) => x.id !== m.id && !x.ready);
        if (waiting.length) return this.send(m, { t: 'error', msg: `Waiting for ${waiting.map((x) => x.name).join(', ')} to be ready.` });
        this.startMatch();
        break;
      }
      case 'kick': {
        const t = this.members.find((x) => x.id === msg.id && x.id !== m.id);
        if (t) t.bot ? this.removeBotMember(t) : this.remove(t, 'kick');
        break;
      }
      case 'addBot':
        if (this.full) return this.send(m, { t: 'error', msg: 'The room is full.' });
        this.addBot();
        this.touch();
        this.broadcastRoom();
        break;
      case 'removeBot': {
        const b = msg.id !== undefined ? this.members.find((x) => x.bot && x.id === msg.id) : [...this.members].reverse().find((x) => x.bot);
        if (b) this.removeBotMember(b);
        break;
      }
      case 'opts': {
        const o = validOpts(msg.opts);
        if (!o) return this.send(m, { t: 'error', msg: 'Bad settings.' });
        if (o.seats < this.members.length) return this.send(m, { t: 'error', msg: 'More people are in the room than that.' });
        this.opts = o;
        this.touch();
        this.broadcastRoom();
        break;
      }
    }
  }

  private removeBotMember(b: Member) {
    this.members = this.members.filter((x) => x !== b);
    this.touch();
    this.broadcastRoom();
  }

  /* ---------- match ---------- */
  private startMatch() {
    if (this.state !== 'lobby') return;
    this.startsAt = 0;
    // Platform rooms: every roster player gets a seat; missing ones are played by a bot and ranked last.
    if (this.roster) {
      for (const r of this.roster) if (!this.byPlayerId(r.playerId) && !this.members.some((x) => x.bot && x.playerId === r.playerId)) this.addBot(r.playerId, r.name);
      const order = (x: Member) => this.roster!.findIndex((r) => r.playerId === x.playerId);
      this.members.sort((a, b) => order(a) - order(b));
    }
    if (this.kind === 'quick') while (this.members.length < Math.max(MIN_PLAYERS, this.opts.seats)) this.addBot();

    const taken = new Set<number>();
    this.seats = this.members.slice(0, this.opts.seats).map((x, seat) => {
      let a = x.avatar;
      for (let i = 0; taken.has(a) && i < PLAYER.colors.length; i++) a = (a + 1) % PLAYER.colors.length;
      taken.add(a);
      return { seat, id: x.id, name: x.name, color: PLAYER.colors[a], bot: x.bot };
    });
    this.seatMember = this.seats.map((s) => s.id);
    const first = this.opts.first >= 0 ? this.opts.first : crypto.randomInt(STAGES.length);
    this.match = new Match({ seats: this.seats.map((s) => ({ name: s.name })), firstStage: first, stages: this.opts.stages, rng });
    this.bots = new Map(this.seats.filter((s) => s.bot).map((s) => [s.seat, new Bot(s.seat)]));
    // Platform roster players who never came are ranked last.
    if (this.roster) this.seats.forEach((s) => { if (s.bot) this.match!.players[s.seat].forfeit = true; });
    this.sentTerrain = 0;
    this.tc = [];
    this.ev = [];
    this.stagesCleared = 0;
    this.matchStartedAt = Date.now();
    this.state = 'playing';
    this.lastResult = null;
    this.broadcastRoom();
    for (const x of this.humans) this.sendMatchStart(x);
  }

  private sendMatchStart(m: Member) {
    if (!this.match) return;
    const seat = this.seatMember.indexOf(m.id);
    this.send(m, { t: 'start', seats: this.seats, you: seat, stages: this.match.stageCount });
    this.send(m, this.terrainMsg());
  }

  private terrainMsg(): ServerMsg {
    const mt = this.match!;
    return { t: 'terrain', v: mt.terrainVersion, si: mt.stageIndex, sn: mt.stageNo, cells: encodeTerrain(mt.terrain.cells) };
  }

  private online(seat: number) {
    const mem = this.member(this.seatMember[seat]);
    return !!mem && !mem.bot && mem.droppedAt === 0;
  }

  private finishMatch() {
    const mt = this.match!;
    const ranks = mt.ranking();
    const rows: ResultRow[] = this.seats.map((s) => {
      const p = mt.players[s.seat];
      return {
        seat: s.seat, name: s.name, color: s.color, rank: ranks[s.seat].rank, score: p.score,
        kills: { ...p.kills }, left: p.left || p.forfeit, bot: s.bot && !this.roster,
      };
    });
    const endedAt = Date.now();
    this.lastResult = {
      t: 'end', outcome: mt.outcome ?? 'abandoned', rows: rows.sort((a, b) => a.rank - b.rank),
      stagesCleared: this.stagesCleared, durationSec: Math.round((endedAt - this.matchStartedAt) / 1000),
    };
    this.state = 'ended';
    this.endedAt = endedAt;
    this.broadcast(this.lastResult);
    this.broadcastRoom();

    // Report the result once. Bots that only filled an empty seat are not players; roster players always are.
    const ranking = this.seats
      .map((s) => ({ s, mem: this.member(s.id), p: mt.players[s.seat] }))
      .filter(({ mem, s }) => (this.roster ? true : !s.bot && !!mem))
      .map(({ s, mem, p }) => ({
        playerId: mem?.playerId || `seat-${s.seat}`,
        rank: ranks[s.seat].rank,
        score: p.score,
        ko: p.kills.basic + p.kills.fast + p.kills.power + p.kills.armor,
        playtimeSec: Math.round((endedAt - this.matchStartedAt) / 1000),
      }));
    if (this.roster) {
      // Rank again among exactly the roster (bots for absent players are still the roster player's seat).
      const rosterIds = new Set(this.roster.map((r) => r.playerId));
      for (const r of this.roster) if (!ranking.some((x) => x.playerId === r.playerId)) ranking.push({ playerId: r.playerId, rank: this.seats.length, score: 0, ko: 0, playtimeSec: 0 });
      for (let i = ranking.length - 1; i >= 0; i--) if (!rosterIds.has(ranking[i].playerId)) ranking.splice(i, 1);
    }
    void this.adapter.saveResult({
      roomCode: this.code, startedAt: this.matchStartedAt, endedAt, stage: STAGES[mt.firstStage].name, ranking,
    });
  }

  private backToLobby() {
    this.state = 'lobby';
    this.match = null;
    this.lastResult = null;
    for (const m of this.members) m.ready = m.bot;
    // People who forfeited and never came back leave the room now.
    this.members = this.members.filter((m) => m.bot || m.token);
    if (!this.member(this.host)) this.migrateHost();
    this.touch();
    this.broadcastRoom();
  }

  /* ---------- the loop (called SIM_HZ times a second) ---------- */
  step() {
    if (this.closed) return;
    const now = Date.now();

    // Reconnect windows.
    for (const m of [...this.members]) {
      if (!m.bot && m.droppedAt && m.token && now - m.droppedAt > RECONNECT_GRACE * 1000) this.remove(m, 'timeout');
    }
    if (this.host !== -1 && (!this.member(this.host) || !this.member(this.host)!.token)) this.migrateHost();

    // A room with no people left closes.
    if (this.onlineHumans.length === 0 && !this.humans.some((m) => m.droppedAt && m.token)) {
      if (this.state === 'playing' && this.match) { this.match.abort(); this.finishMatch(); }
      if (this.kind !== 'platform' || this.state !== 'lobby' || this.firstJoinAt) return this.close();
    }

    switch (this.state) {
      case 'lobby': this.lobbyStep(now); break;
      case 'playing': this.playStep(); break;
      case 'ended':
        if (now - this.endedAt > ENDED_KEEP * 1000) this.close();
        break;
    }
  }

  private lobbyStep(now: number) {
    if (now - this.lastActivity > LOBBY_MAX_WAIT * 1000) return this.close();
    let startsIn = 0;
    if (this.kind === 'quick') {
      if (this.full && this.members.every((m) => m.bot || m.droppedAt === 0)) return this.startMatch();
      if (this.onlineHumans.length >= MIN_PLAYERS) {
        if (!this.startsAt) { this.startsAt = now + LOBBY_WAIT * 1000; this.broadcastRoom(); }
      } else if (this.startsAt) { this.startsAt = 0; this.broadcastRoom(); }
      startsIn = this.startsAt;
    } else if (this.kind === 'platform' && this.roster) {
      if (this.roster.every((r) => this.byPlayerId(r.playerId)?.droppedAt === 0)) return this.startMatch();
      if (this.firstJoinAt && !this.startsAt) { this.startsAt = this.firstJoinAt + PLATFORM_WAIT * 1000; this.broadcastRoom(); }
      startsIn = this.startsAt;
    }
    if (startsIn && now >= startsIn) this.startMatch();
  }

  private playStep() {
    const mt = this.match!;
    for (const [seat, bot] of this.bots) {
      if (this.online(seat) && !mt.players[seat].forfeit) continue;
      mt.setInput(seat, bot.think(mt));
    }
    // Players who dropped (within their grace) are driven by a bot too.
    for (let seat = 0; seat < this.seats.length; seat++) {
      if (this.bots.has(seat)) continue;
      const mem = this.member(this.seatMember[seat]);
      if (mem && mem.droppedAt) { this.bots.set(seat, new Bot(seat)); }
    }
    const before = mt.stageNo;
    mt.step();
    if (mt.stageNo !== before) this.stagesCleared = mt.stageNo;
    this.tc.push(...mt.terrain.takeChanges());
    this.ev.push(...mt.takeEvents());

    if (mt.tick % SNAPSHOT_EVERY === 0 || mt.phase === 'over') {
      if (this.sentTerrain !== mt.terrainVersion) {
        this.sentTerrain = mt.terrainVersion;
        this.tc = [];
        this.broadcast(this.terrainMsg());
      }
      this.broadcast(encodeSnapshot(mt, this.tc, this.ev, (s) => this.online(s)));
      this.tc = [];
      this.ev = [];
    }
    if (mt.phase === 'over') {
      if (mt.outcome === 'victory') this.stagesCleared = mt.stageCount;
      this.finishMatch();
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const m of this.humans) if (m.ws) { this.send(m, { t: 'error', msg: 'The room closed.', fatal: true }); m.ws.close(1000, 'closed'); }
  }

  /* ---------- sending ---------- */
  send(m: Member, msg: ServerMsg) {
    if (m.ws && m.ws.readyState === 1) m.ws.send(JSON.stringify(msg));
  }

  broadcast(msg: ServerMsg) {
    const data = JSON.stringify(msg);
    for (const m of this.members) if (m.ws && m.ws.readyState === 1) m.ws.send(data);
  }

  broadcastRoom() {
    const players: PlayerInfo[] = this.members.map((m) => ({
      id: m.id, name: m.name, avatar: m.avatar, ready: m.ready, bot: m.bot, online: m.bot || m.droppedAt === 0,
    }));
    const startsIn = this.startsAt ? Math.max(0, Math.ceil((this.startsAt - Date.now()) / 1000)) : 0;
    this.broadcast({ t: 'room', code: this.code, state: this.state, host: this.host, players, opts: this.opts, startsIn, platform: this.kind === 'platform' });
  }

  /** Called once a second so countdowns tick on screen. */
  heartbeat() {
    if (this.state === 'lobby' && this.startsAt) this.broadcastRoom();
  }
}

export const sanitizeName = (v: unknown) => cleanName(v, NAME_MAX);
