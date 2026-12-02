/* =====================================================================
 *  PlatformAdapter: everything that depends on WHERE the game runs.
 *  Game logic never names a platform; it only talks to this interface.
 *    local = an ordinary web game (menu, typed names, rooms by code)
 *    naka  = launched from NAKALITE (launch token, roster, reported results)
 *  Pick one with the PLATFORM env variable.
 * ===================================================================== */
import type { ClientMsg } from '../../shared/protocol.ts';

export type JoinMsg = Extract<ClientMsg, { t: 'join' }>;

export interface RosterEntry {
  playerId: string;
  name: string;
}

export interface Identity {
  playerId: string;
  name: string;
  avatar?: number;
  /** The room this player must sit in (platform: the session id). */
  roomHint?: string;
  /** Platform: everyone who may sit in that room, in seat order. */
  roster?: RosterEntry[];
}

export interface RankEntry {
  playerId: string;
  rank: number;
  score: number;
  ko: number;
  playtimeSec: number;
}

export interface MatchRecord {
  roomCode: string;
  startedAt: number;
  endedAt: number;
  stage: string;
  ranking: RankEntry[];
}

export interface PlatformAdapter {
  readonly kind: 'local' | 'naka';
  /** Turns a join message into a player identity, or an error to show. */
  identify(join: JoinMsg): Promise<Identity | { error: string }>;
  /** May this player play in this room? */
  canPlay(playerId: string, roomCode: string): Promise<boolean>;
  /** Reports a finished match. ok = delivered or safely queued; retry = worth trying again later. */
  saveResult(record: MatchRecord): Promise<{ ok: boolean; retry: boolean }>;
  /** Called once at start-up and then every minute (deliver results that failed earlier). */
  flush?(): Promise<void>;
}
