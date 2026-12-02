/* =====================================================================
 *  Bot: drives a player's tank. Fills empty seats, and takes over the seat of
 *  a player who dropped until they come back. It only produces the same input a
 *  person would send ({dir, fire}), so it can never cheat.
 * ===================================================================== */
import crypto from 'node:crypto';
import { STEP, TILE } from '../shared/constants.ts';
import { DX, DY, T, type Dir, type Match, type PlayerInput, type Tank } from '../shared/rules.ts';

const rnd = () => crypto.randomInt(1_000_000) / 1_000_000;

export class Bot {
  private goal: Dir = 0;
  private replan = 0;
  private lastX = -1;
  private lastY = -1;
  private stuckFor = 0;
  private wander = 0;

  constructor(readonly seat: number) {}

  think(m: Match): PlayerInput {
    const me = m.playerTank(this.seat);
    if (!me || !me.alive || me.spawnTimer > 0 || m.phase !== 'play') return { dir: -1, fire: false };
    const cx = me.x + 8, cy = me.y + 8;

    // Stuck detection: shoot whatever is in the way and wander a little.
    if (Math.abs(me.x - this.lastX) < 0.01 && Math.abs(me.y - this.lastY) < 0.01) this.stuckFor += STEP;
    else this.stuckFor = 0;
    this.lastX = me.x; this.lastY = me.y;

    const enemies = m.tanks.filter((t) => t.team === 'e' && t.alive && t.spawnTimer <= 0);

    // 1. An enemy in a straight line with nothing hard in between: face it and fire.
    for (const e of enemies) {
      const ex = e.x + 8, ey = e.y + 8;
      let dir: Dir | null = null;
      if (Math.abs(ex - cx) < 6) dir = ey < cy ? 0 : 2;
      else if (Math.abs(ey - cy) < 6) dir = ex < cx ? 3 : 1;
      if (dir === null || !this.clearShot(m, me, dir, e)) continue;
      return { dir: dir === me.dir ? -1 : dir, fire: dir === me.dir };
    }

    // 2. Pick where to head: a power-up nearby, an enemy close to the beacon, else the nearest enemy.
    this.replan -= STEP;
    if (this.wander > 0) this.wander -= STEP;
    if (this.stuckFor > 0.35) {
      this.stuckFor = 0;
      this.wander = 0.6 + rnd() * 0.6;
      this.goal = ([0, 1, 2, 3] as Dir[]).filter((d) => d !== this.goal)[crypto.randomInt(3)];
      return { dir: this.goal, fire: true };
    }
    if (this.replan <= 0 && this.wander <= 0) {
      this.replan = 0.4 + rnd() * 0.5;
      const base = m.terrain.base;
      let tx = base.x + 8, ty = base.y - 40;
      const pu = m.powerUp;
      const threat = enemies.find((e) => Math.abs(e.x - base.x) < 64 && Math.abs(e.y - base.y) < 64);
      if (pu && Math.hypot(pu.x + 8 - cx, pu.y + 8 - cy) < 90) { tx = pu.x + 8; ty = pu.y + 8; }
      else if (threat) { tx = threat.x + 8; ty = threat.y + 8; }
      else if (enemies.length) {
        const near = enemies.reduce((a, b) => (Math.hypot(a.x - me.x, a.y - me.y) < Math.hypot(b.x - me.x, b.y - me.y) ? a : b));
        tx = near.x + 8; ty = near.y + 8;
      }
      const dx = tx - cx, dy = ty - cy;
      if (Math.abs(dx) < 4 && Math.abs(dy) < 4) this.goal = me.dir;
      else if (Math.abs(dx) > Math.abs(dy) ? rnd() < 0.7 : rnd() < 0.3) this.goal = dx < 0 ? 3 : 1;
      else this.goal = dy < 0 ? 0 : 2;
    }
    // Fire now and then while driving (clears bricks), but never into a teammate or the beacon.
    const fire = rnd() < 0.08 && this.safeToFire(m, me);
    return { dir: this.goal, fire };
  }

  /** No steel, water-is-fine, no teammate and no beacon between me and the target. */
  private clearShot(m: Match, me: Tank, dir: Dir, target: Tank) {
    if (!this.safeToFire(m, me, dir)) return false;
    let x = me.x + 8, y = me.y + 8;
    const tx = target.x + 8, ty = target.y + 8;
    for (let i = 0; i < 60; i++) {
      x += DX[dir] * 4; y += DY[dir] * 4;
      if (Math.abs(x - tx) < 8 && Math.abs(y - ty) < 8) return true;
      const c = m.terrain.get(Math.floor(x / 4), Math.floor(y / 4));
      if (c === T.STEEL || c === T.BASE || c === -1) return false;
    }
    return false;
  }

  private safeToFire(m: Match, me: Tank, dir: Dir = me.dir) {
    const base = m.terrain.base;
    // Never shoot toward the beacon from close by.
    const bx = base.x + 8, by = base.y + 8, cx = me.x + 8, cy = me.y + 8;
    if (dir === 2 && Math.abs(cx - bx) < 16 && cy < by) return false;
    if (dir === 1 && Math.abs(cy - by) < 16 && cx < bx) return false;
    if (dir === 3 && Math.abs(cy - by) < 16 && cx > bx) return false;
    for (const o of m.tanks) {
      if (o.team !== 'p' || o === me || !o.alive) continue;
      const ox = o.x + 8, oy = o.y + 8;
      if ((dir === 0 || dir === 2) && Math.abs(ox - cx) < TILE && (dir === 0 ? oy < cy : oy > cy)) return false;
      if ((dir === 1 || dir === 3) && Math.abs(oy - cy) < TILE && (dir === 3 ? ox < cx : ox > cx)) return false;
    }
    return true;
  }
}
