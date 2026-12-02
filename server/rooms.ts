/* =====================================================================
 *  RoomManager: creates, finds and removes rooms; quick match; room codes;
 *  the join / resume handshake; rooms-per-IP limit.
 * ===================================================================== */
import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import { ROOMS_PER_IP } from '../shared/constants.ts';
import type { ClientMsg } from '../shared/protocol.ts';
import { defaultOpts, Room, validOpts, type Member } from './room.ts';
import type { PlatformAdapter } from './platform/adapter.ts';

export interface Conn {
  ws: WebSocket;
  ip: string;
  room: Room | null;
  member: Member | null;
  busy: boolean; // a join is being looked up (platform identify is async)
}

const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I / O

export class RoomManager {
  readonly rooms = new Map<string, Room>();
  /** Platform sessions that already played their one match. */
  private finishedSessions = new Set<string>();

  constructor(private adapter: PlatformAdapter) {}

  private makeCode(): string {
    let code: string;
    do code = Array.from({ length: 4 }, () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]).join('');
    while (this.rooms.has(code));
    return code;
  }

  private roomsOwnedBy(ip: string) {
    let n = 0;
    for (const r of this.rooms.values()) if (!r.closed && r.humans.some((m) => m.ip === ip)) n++;
    return n;
  }

  private error(c: Conn, msg: string, fatal = false) {
    if (c.ws.readyState === 1) c.ws.send(JSON.stringify({ t: 'error', msg, fatal }));
    if (fatal) c.ws.close(1000, 'refused');
  }

  async join(c: Conn, msg: Extract<ClientMsg, { t: 'join' }>) {
    if (c.room || c.busy) return;
    const platform = this.adapter.kind === 'naka';
    if (platform !== (msg.mode === 'platform')) return this.error(c, platform ? 'Open this game from the platform to play.' : 'Unknown join mode.', true);
    c.busy = true;
    let who;
    try {
      who = await this.adapter.identify(msg);
    } finally {
      c.busy = false;
    }
    if (c.ws.readyState !== 1) return;
    if ('error' in who) return this.error(c, who.error, true);

    let room: Room | undefined;
    if (msg.mode === 'platform') {
      const code = who.roomHint!;
      if (this.finishedSessions.has(code)) return this.error(c, 'This match is already over.', true);
      if (!(await this.adapter.canPlay(who.playerId, code))) return this.error(c, 'You are not in this match.', true);
      room = this.rooms.get(code);
      if (!room || room.closed) {
        room = new Room(code, 'platform', defaultOpts(), this.adapter, who.roster ?? []);
        this.rooms.set(code, room);
      }
      // Already seated (another tab, or back after a drop): take the seat over.
      const existing = room.byPlayerId(who.playerId);
      if (existing) {
        if (!existing.token) return this.error(c, 'You left this match.', true);
        room.resume(existing, c.ws);
        return this.attach(c, room, existing);
      }
      const claimed = room.state === 'playing' ? room.claimSeat(who.playerId, c.ws, who.name) : null;
      if (claimed) return this.attach(c, room, claimed);
      if (room.state !== 'lobby') return this.error(c, 'This match is already over.', true);
      return this.attach(c, room, room.addHuman(c.ws, who.name, 0, who.playerId, c.ip));
    }

    if (msg.mode === 'code') {
      const code = typeof msg.code === 'string' ? msg.code.toUpperCase().trim() : '';
      room = this.rooms.get(code);
      if (!room || room.closed || room.kind === 'platform') return this.error(c, 'Room not found');
      if (room.state !== 'lobby') return this.error(c, 'Game already started');
      if (room.full) return this.error(c, 'Room is full');
    } else if (msg.mode === 'quick') {
      const open = [...this.rooms.values()].filter((r) => r.joinable && r.opts.pub && r.kind !== 'platform');
      open.sort((a, b) => b.members.length - a.members.length);
      room = open[0];
    }
    if (!room) {
      if (this.roomsOwnedBy(c.ip) >= ROOMS_PER_IP) return this.error(c, 'Too many rooms from this network. Close one first.');
      const opts = msg.mode === 'create' ? validOpts(msg.opts) ?? defaultOpts() : defaultOpts();
      room = new Room(this.makeCode(), msg.mode === 'create' ? 'host' : 'quick', opts, this.adapter);
      this.rooms.set(room.code, room);
    }
    this.attach(c, room, room.addHuman(c.ws, who.name, who.avatar ?? 0, who.playerId, c.ip));
  }

  resume(c: Conn, msg: Extract<ClientMsg, { t: 'resume' }>) {
    if (c.room) return;
    const room = typeof msg.code === 'string' ? this.rooms.get(msg.code) : undefined;
    const m = room && !room.closed && typeof msg.token === 'string' && msg.token ? room.byToken(msg.token) : undefined;
    if (!room || !m) return this.error(c, 'resume-failed');
    room.resume(m, c.ws);
    this.attach(c, room, m);
  }

  private attach(c: Conn, room: Room, m: Member) {
    c.room = room;
    c.member = m;
  }

  /** The socket closed. */
  disconnect(c: Conn) {
    if (c.room && c.member && c.member.ws === c.ws) c.room.dropped(c.member);
    c.room = null;
    c.member = null;
  }

  /** After a Leave, the socket may join another room. */
  detach(c: Conn) {
    c.room = null;
    c.member = null;
  }

  step() {
    for (const [code, r] of this.rooms) {
      r.step();
      if (r.kind === 'platform' && r.state === 'ended') this.finishedSessions.add(code);
      if (r.closed) this.rooms.delete(code);
    }
  }

  heartbeat() {
    for (const r of this.rooms.values()) r.heartbeat();
  }
}
