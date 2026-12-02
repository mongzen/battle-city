/* =====================================================================
 *  Every message between client and server. Discriminated by `t`.
 *  Keys are short on the messages sent often (snapshots, input) to keep mobile traffic small.
 * ===================================================================== */
import type { MatchOutcome, MatchPhase, MatchEvent } from './rules.ts';
import type { EnemyKind, PowerUpKind } from './constants.ts';

export interface RoomOpts {
  pub: boolean; // listed for quick play
  seats: number; // 2..4
  stages: number; // stages per match, 1..6
  first: number; // first stage index 0..5, or -1 for random
}

export type RoomState = 'lobby' | 'playing' | 'ended';

export interface PlayerInfo {
  id: number; // member id inside the room (stable across reconnects)
  name: string;
  avatar: number; // colour index into PLAYER.colors
  ready: boolean;
  bot: boolean;
  online: boolean; // false while a dropped player may still come back
}

export type JoinMode = 'quick' | 'create' | 'code' | 'platform';

export type ClientMsg =
  | { t: 'join'; mode: JoinMode; name: string; avatar: number; code?: string; opts?: RoomOpts; token?: string }
  | { t: 'resume'; code: string; token: string }
  | { t: 'ready'; v: boolean }
  | { t: 'avatar'; v: number }
  | { t: 'host'; a: 'start' | 'kick' | 'addBot' | 'removeBot' | 'opts'; id?: number; opts?: RoomOpts }
  | { t: 'leave' }
  | { t: 'rematch' }
  | { t: 'chat'; e: number } // emote id only, no free text
  | { t: 'ping'; c: number }
  | { t: 'in'; d: number; f: 0 | 1 }; // input: d = -1 none / 0 up / 1 right / 2 down / 3 left, f = fire held

/** A seat in a running match. */
export interface SeatInfo {
  seat: number;
  id: number; // member id
  name: string;
  color: string;
  bot: boolean;
}

/** [id, x, y, dir, kind, seat, hp, flags] — kind: 0 player, 1 basic, 2 fast, 3 power, 4 armor */
export type TankTuple = [number, number, number, number, number, number, number, number];
export const TANK_FLAG = { spawning: 1, shield: 2, moving: 4, bonus: 8, stunned: 16, frozen: 32 } as const;
export const KIND_CODES: (EnemyKind | 'player')[] = ['player', 'basic', 'fast', 'power', 'armor'];
/** [id, x, y, dir, team] team: 0 player, 1 enemy */
export type BulletTuple = [number, number, number, number, number];
/** [id, kind, x, y, blinking] */
export type PowerUpTuple = [number, PowerUpKind, number, number, 0 | 1];
/** per seat: [score, lives, level, kills, online, left] */
export type PlayerTuple = [number, number, number, number, 0 | 1, 0 | 1];

export interface Snapshot {
  t: 'snap';
  k: number; // server tick
  ph: MatchPhase;
  pt: number; // seconds in this phase
  sn: number; // stage number within the match (0-based)
  si: number; // stage index into STAGES
  tk: TankTuple[];
  bl: BulletTuple[];
  pu: PowerUpTuple | null;
  tc: number[]; // terrain changes [cell, type, ...]
  ev: MatchEvent[];
  pl: PlayerTuple[];
  el: number; // enemies left this stage (queue + field)
  et: number; // enemies this stage in total
  fz: 0 | 1; // enemies frozen
  bd: 0 | 1; // beacon destroyed
}

export interface ResultRow {
  seat: number;
  name: string;
  color: string;
  rank: number;
  score: number;
  kills: Record<EnemyKind, number>;
  left: boolean;
  bot: boolean;
}

export type ServerMsg =
  | { t: 'welcome'; you: number; token: string; code: string; platform: boolean }
  | { t: 'room'; code: string; state: RoomState; host: number; players: PlayerInfo[]; opts: RoomOpts; startsIn: number; platform: boolean }
  | { t: 'kicked' }
  | { t: 'error'; msg: string; fatal?: boolean }
  | { t: 'pong'; c: number }
  | { t: 'chat'; id: number; e: number }
  | { t: 'start'; seats: SeatInfo[]; you: number; stages: number }
  | { t: 'terrain'; v: number; si: number; sn: number; cells: string }
  | Snapshot
  | { t: 'end'; outcome: MatchOutcome; rows: ResultRow[]; stagesCleared: number; durationSec: number };

export const EMOTES = ['👍', '😂', '😱', '🔥', 'GG', '🙏'];

/* ---------- validation helpers (the server trusts nothing) ---------- */
export const isInt = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

export function cleanName(v: unknown, max: number): string {
  const s = typeof v === 'string' ? v.replace(/[<>&"'`\u0000-\u001f]/g, '').trim().slice(0, max) : '';
  return s;
}
