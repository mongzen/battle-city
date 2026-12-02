/* Turns a Match into the compact messages sent to clients. Shared so tests can check it. */
import { PLAYER } from './constants.ts';
import type { Match, MatchEvent } from './rules.ts';
import { KIND_CODES, TANK_FLAG, type PlayerTuple, type Snapshot, type TankTuple } from './protocol.ts';

const r1 = (v: number) => Math.round(v * 10) / 10;

export function encodeSnapshot(m: Match, tc: number[], ev: MatchEvent[], online: (seat: number) => boolean): Snapshot {
  const tk: TankTuple[] = m.tanks
    .filter((t) => t.alive)
    .map((t) => {
      let f = 0;
      if (t.spawnTimer > 0) f |= TANK_FLAG.spawning;
      if (t.shield > 0) f |= TANK_FLAG.shield;
      if (t.moving) f |= TANK_FLAG.moving;
      if (t.bonus) f |= TANK_FLAG.bonus;
      if (t.stun > 0) f |= TANK_FLAG.stunned;
      if (t.team === 'e' && m.freezeTimer > 0) f |= TANK_FLAG.frozen;
      return [t.id, r1(t.x), r1(t.y), t.dir, KIND_CODES.indexOf(t.kind), t.seat, t.hp, f];
    });
  const pl: PlayerTuple[] = m.players.map((p) => [
    p.score,
    p.lives,
    p.level,
    p.kills.basic + p.kills.fast + p.kills.power + p.kills.armor,
    online(p.seat) ? 1 : 0,
    p.left ? 1 : 0,
  ]);
  const pu = m.powerUp;
  return {
    t: 'snap',
    k: m.tick,
    ph: m.phase,
    pt: r1(m.phaseTime),
    sn: m.stageNo,
    si: m.stageIndex,
    tk,
    bl: m.bullets.filter((b) => b.alive).map((b) => [b.id, r1(b.x), r1(b.y), b.dir, b.team === 'p' ? 0 : 1]),
    pu: pu ? [pu.id, pu.kind, pu.x, pu.y, pu.life < 4 ? 1 : 0] : null,
    tc,
    ev,
    pl,
    el: m.enemiesLeft,
    et: m.enemiesTotal,
    fz: m.freezeTimer > 0 ? 1 : 0,
    bd: m.terrain.base.destroyed ? 1 : 0,
  };
}

/** Full terrain as a string of digits, one per 4px cell (52x52). */
export const encodeTerrain = (cells: Uint8Array) => Array.from(cells, (c) => String.fromCharCode(48 + c)).join('');
export const decodeTerrain = (s: string) => Uint8Array.from(s, (ch) => ch.charCodeAt(0) - 48);

export const seatColor = (avatar: number) => PLAYER.colors[((avatar % PLAYER.colors.length) + PLAYER.colors.length) % PLAYER.colors.length];
