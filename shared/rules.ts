/* =====================================================================
 *  The rules engine: one co-op match of BRICKFRONT ONLINE.
 *
 *  The server owns a Match, feeds it each player's input and calls step() 60 times a second.
 *  Everything random goes through the `rng` passed in (the server uses crypto, tests use a seed),
 *  so the same seed and inputs always give the same match.
 *
 *  No three / DOM / node imports here: this file runs on both sides.
 * ===================================================================== */
import {
  AI, BASE_POS, BONUS, BULLET_SIZE, CELL, CELLS, ENEMY, ENEMY_ORDER, ENEMY_TYPES, FIELD, GRID, ICE_SLIDE, MATCH, PLAYER,
  POWERUP_KINDS, POWERUPS, STAGES, STEP, TILE,
  type EnemyKind, type PowerUpKind, type StageDef,
} from './constants.ts';

export type Rng = () => number; // [0, 1)

/* ---------- directions ---------- */
export type Dir = 0 | 1 | 2 | 3; // up, right, down, left
export const DX = [0, 1, 0, -1];
export const DY = [-1, 0, 1, 0];
const isHorizontal = (d: Dir) => d === 1 || d === 3;
const DIRS: Dir[] = [0, 1, 2, 3];

/* ---------- terrain ---------- */
export const T = { EMPTY: 0, BRICK: 1, STEEL: 2, WATER: 3, FOREST: 4, ICE: 5, BASE: 6 } as const;

// Stage-map character -> [terrain, x0, y0, x1, y1] (cells, out of 4 per tile)
const TILE_CHARS: Record<string, [number, number, number, number, number]> = {
  '.': [T.EMPTY, 0, 0, 4, 4],
  B: [T.BRICK, 0, 0, 4, 4], S: [T.STEEL, 0, 0, 4, 4], W: [T.WATER, 0, 0, 4, 4],
  F: [T.FOREST, 0, 0, 4, 4], I: [T.ICE, 0, 0, 4, 4],
  '[': [T.BRICK, 0, 0, 2, 4], ']': [T.BRICK, 2, 0, 4, 4],
  '^': [T.BRICK, 0, 0, 4, 2], _: [T.BRICK, 0, 2, 4, 4],
  '{': [T.STEEL, 0, 0, 2, 4], '}': [T.STEEL, 2, 0, 4, 4],
};

export const overlap = (ax: number, ay: number, aw: number, ah: number, bx: number, by: number, bw: number, bh: number) =>
  ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Checks a stage map; returns a list of problems (empty = fine). Used by tests and at start-up. */
export function validateStage(stage: StageDef): string[] {
  const errors: string[] = [];
  if (stage.map.length !== GRID) errors.push(`${stage.name}: ${stage.map.length} rows, expected ${GRID}`);
  stage.map.forEach((row, y) => {
    if (row.length !== GRID) errors.push(`${stage.name}: row ${y} has ${row.length} characters, expected ${GRID}`);
    for (const ch of row) if (!TILE_CHARS[ch]) errors.push(`${stage.name}: unknown character "${ch}" in row ${y}`);
  });
  for (const k of Object.keys(stage.enemies)) if (!(k in ENEMY_TYPES)) errors.push(`${stage.name}: unknown enemy kind "${k}"`);
  return errors;
}

export class Terrain {
  readonly cells = new Uint8Array(CELLS * CELLS);
  /** Cells changed since the last takeChanges(): [index, type, index, type, ...] */
  private changes: number[] = [];
  readonly base = { x: BASE_POS[0] * TILE, y: BASE_POS[1] * TILE, destroyed: false };
  readonly fortCells: number[] = [];

  constructor(stage: StageDef) {
    for (let ty = 0; ty < GRID; ty++) {
      const row = stage.map[ty] ?? '';
      for (let tx = 0; tx < GRID; tx++) {
        const [type, x0, y0, x1, y1] = TILE_CHARS[row[tx] ?? '.'] ?? TILE_CHARS['.'];
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) this.cells[(ty * 4 + y) * CELLS + tx * 4 + x] = type;
      }
    }
    // Keep spawns and the beacon area clear whatever the map says.
    for (const [sx, sy] of PLAYER.spawns) this.fillPx(sx * TILE, sy * TILE, sx * TILE + TILE, sy * TILE + TILE, T.EMPTY);
    for (const col of ENEMY.spawnColumns) this.fillPx(col * TILE, 0, col * TILE + TILE, TILE, T.EMPTY);
    const [bx, by] = BASE_POS;
    this.fillPx((bx - 1) * TILE, (by - 1) * TILE, (bx + 2) * TILE, (by + 1) * TILE, T.EMPTY);
    this.fillPx(this.base.x, this.base.y, this.base.x + TILE, this.base.y + TILE, T.BASE);
    // The 8px-thick wall around the beacon.
    for (let y = (this.base.y - 8) / CELL; y < (this.base.y + TILE) / CELL; y++) {
      for (let x = (this.base.x - 8) / CELL; x < (this.base.x + TILE + 8) / CELL; x++) {
        if (this.get(x, y) !== T.BASE) this.fortCells.push(y * CELLS + x);
      }
    }
    for (const i of this.fortCells) this.cells[i] = T.BRICK;
    this.changes = [];
  }

  get(cx: number, cy: number): number {
    if (cx < 0 || cy < 0 || cx >= CELLS || cy >= CELLS) return -1;
    return this.cells[cy * CELLS + cx];
  }

  set(cx: number, cy: number, type: number) {
    if (cx < 0 || cy < 0 || cx >= CELLS || cy >= CELLS) return;
    const i = cy * CELLS + cx;
    if (this.cells[i] === type) return;
    this.cells[i] = type;
    this.changes.push(i, type);
  }

  takeChanges(): number[] {
    const c = this.changes;
    this.changes = [];
    return c;
  }

  fillPx(x0: number, y0: number, x1: number, y1: number, type: number) {
    for (let y = y0 / CELL; y < y1 / CELL; y++) for (let x = x0 / CELL; x < x1 / CELL; x++) this.set(x, y, type);
  }

  /** Calls fn(type, cx, cy) for every cell under a pixel rectangle; stops when fn returns true. */
  forCells(x: number, y: number, w: number, h: number, fn: (t: number, cx: number, cy: number) => boolean | void): boolean {
    const x0 = Math.floor(x / CELL), x1 = Math.floor((x + w - 0.001) / CELL);
    const y0 = Math.floor(y / CELL), y1 = Math.floor((y + h - 0.001) / CELL);
    for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) if (fn(this.get(cx, cy), cx, cy)) return true;
    return false;
  }

  blocksTank(x: number, y: number, w: number, h: number): boolean {
    if (x < 0 || y < 0 || x + w > FIELD || y + h > FIELD) return true;
    return this.forCells(x, y, w, h, (t) => t === T.BRICK || t === T.STEEL || t === T.WATER || t === T.BASE);
  }

  isIceAt(px: number, py: number) {
    return this.get(Math.floor(px / CELL), Math.floor(py / CELL)) === T.ICE;
  }

  /**
   * A bullet touching terrain. null = nothing hit. Bricks go in a 16px strip across the bullet's
   * path, one 4px layer deep (two layers, and steel too, for a steel-breaking bullet).
   */
  bulletHit(b: Bullet): { base: boolean; brick: boolean; steel: boolean } | null {
    const s = BULLET_SIZE, bx = b.x - s / 2, by = b.y - s / 2;
    let solid = false, base = false;
    this.forCells(bx, by, s, s, (t) => {
      if (t === T.BASE) base = true;
      if (t === T.BRICK || t === T.STEEL || t === T.BASE) solid = true;
    });
    if (!solid) return null;
    if (base) return { base: true, brick: false, steel: false };

    const dx = DX[b.dir], dy = DY[b.dir], vertical = dx === 0;
    const isSolid = (t: number) => t === T.BRICK || t === T.STEEL;
    const lines: number[] = [];
    for (let i = Math.floor((vertical ? by : bx) / CELL); i <= Math.floor(((vertical ? by : bx) + s - 0.001) / CELL); i++) lines.push(i);
    if ((vertical ? dy : dx) > 0) lines.reverse();
    const p0 = Math.floor((vertical ? bx : by) / CELL), p1 = Math.floor(((vertical ? bx : by) + s - 0.001) / CELL);
    let line: number | null = null;
    for (const l of lines) {
      for (let p = p0; p <= p1; p++) if (isSolid(vertical ? this.get(p, l) : this.get(l, p))) { line = l; break; }
      if (line !== null) break;
    }
    if (line === null) return null;

    const center = vertical ? b.x : b.y;
    const s0 = Math.floor((center - 8) / CELL), s1 = Math.floor((center + 8 - 0.001) / CELL);
    const step = vertical ? dy : dx;
    let brick = false, steel = false;
    for (let k = 0; k < (b.breaksSteel ? 2 : 1); k++) {
      const l = line + k * step;
      for (let p = s0; p <= s1; p++) {
        const cx = vertical ? p : l, cy = vertical ? l : p, t = this.get(cx, cy);
        if (t === T.BRICK) { this.set(cx, cy, T.EMPTY); brick = true; }
        else if (t === T.STEEL) { steel = true; if (b.breaksSteel) this.set(cx, cy, T.EMPTY); }
      }
    }
    return { base: false, brick, steel: steel && !b.breaksSteel };
  }
}

/* ---------- entities ---------- */
export interface Bullet {
  id: number;
  ownerId: number;
  team: 'p' | 'e';
  x: number; // centre
  y: number;
  dir: Dir;
  speed: number;
  breaksSteel: boolean;
  alive: boolean;
}

export interface Tank {
  id: number;
  team: 'p' | 'e';
  seat: number; // players: seat index; enemies: -1
  kind: EnemyKind | 'player';
  x: number; // top-left, px
  y: number;
  dir: Dir;
  speed: number;
  bulletSpeed: number;
  maxBullets: number;
  breaksSteel: boolean;
  hp: number;
  bulletsOut: number;
  shield: number;
  spawnTimer: number;
  stun: number;
  alive: boolean;
  moving: boolean;
  bonus: boolean;
  // enemy AI clocks
  turnClock: number;
  fireClock: number;
  stuck: number;
  slideTime: number;
}

export interface PowerUp {
  id: number;
  kind: PowerUpKind;
  x: number;
  y: number;
  life: number;
}

export interface PlayerInput {
  dir: Dir | -1; // -1 = not moving
  fire: boolean;
}

export interface PlayerState {
  seat: number;
  name: string;
  tankId: number; // id of the current tank, -1 when none
  lives: number;
  level: number;
  score: number;
  nextLifeAt: number;
  kills: Record<EnemyKind, number>;
  stageKills: Record<EnemyKind, number>;
  respawnTimer: number;
  fireClock: number;
  left: boolean; // left the match for good: tank removed, ranked last
  forfeit: boolean; // gone for good but a bot keeps driving the tank for the team: ranked last
  input: PlayerInput;
}

export type MatchPhase = 'intro' | 'play' | 'summary' | 'ending' | 'over';
export type MatchOutcome = 'victory' | 'beacon' | 'wiped' | 'abandoned';

/** Something the client should show or play. Sent with the next snapshot. */
export type MatchEvent =
  | { k: 'sfx'; n: string; s?: number } // sound name; s = seat it belongs to (only that player hears it), absent = everyone
  | { k: 'fx'; x: number; y: number; b: 0 | 1 } // explosion, b = big
  | { k: 'pop'; x: number; y: number; v: number } // score popup
  | { k: 'pu'; s: number; n: PowerUpKind }; // seat s picked up power-up n

const zeroKills = (): Record<EnemyKind, number> => ({ basic: 0, fast: 0, power: 0, armor: 0 });

export interface MatchOptions {
  seats: { name: string }[]; // in seat order
  firstStage: number; // index into STAGES
  stages: number; // how many stages this match plays
  rng: Rng;
}

export class Match {
  readonly rng: Rng;
  readonly players: PlayerState[];
  readonly stageCount: number;
  readonly firstStage: number;
  stageNo = 0; // 0-based within this match
  stageIndex = 0; // index into STAGES
  terrain!: Terrain;
  tanks: Tank[] = [];
  bullets: Bullet[] = [];
  powerUp: PowerUp | null = null;
  phase: MatchPhase = 'intro';
  phaseTime = 0;
  outcome: MatchOutcome | null = null;
  tick = 0;
  freezeTimer = 0;
  shovelTimer = 0;
  fortSteel = false;
  queue: EnemyKind[] = [];
  enemiesTotal = 0;
  spawnIndex = 0;
  spawnClock = 0;
  spawnInterval = 0;
  clearClock = 0;
  private nextId = 1;
  private events: MatchEvent[] = [];
  /** Bumped whenever the terrain is replaced (a new stage): the client reloads it in full. */
  terrainVersion = 0;

  constructor(opts: MatchOptions) {
    this.rng = opts.rng;
    this.stageCount = Math.max(1, Math.min(STAGES.length, opts.stages));
    this.firstStage = ((opts.firstStage % STAGES.length) + STAGES.length) % STAGES.length;
    this.players = opts.seats.map((s, seat) => ({
      seat,
      name: s.name,
      tankId: -1,
      lives: PLAYER.lives,
      level: 0,
      score: 0,
      nextLifeAt: PLAYER.extraLifeEvery,
      kills: zeroKills(),
      stageKills: zeroKills(),
      respawnTimer: 0,
      fireClock: 0,
      left: false,
      forfeit: false,
      input: { dir: -1, fire: false },
    }));
    this.loadStage(0);
  }

  /* ---------- helpers ---------- */
  private rand(a: number, b: number) { return a + this.rng() * (b - a); }
  private pick<X>(list: X[]): X { return list[Math.floor(this.rng() * list.length)]; }
  private emit(e: MatchEvent) { this.events.push(e); }
  takeEvents(): MatchEvent[] { const e = this.events; this.events = []; return e; }
  tankById(id: number) { return this.tanks.find((t) => t.id === id); }
  playerTank(seat: number) { const p = this.players[seat]; return p ? this.tankById(p.tankId) : undefined; }
  get stage(): StageDef { return STAGES[this.stageIndex]; }
  get enemiesLeft() { return this.queue.length + this.tanks.filter((t) => t.team === 'e' && t.alive).length; }
  /** Players still able to play (lives left or alive, and not gone). */
  get playersInFight() { return this.players.filter((p) => !p.left && (p.lives > 0 || this.playerTank(p.seat)?.alive)); }
  private active(t: Tank) { return t.alive && t.spawnTimer <= 0; }

  /* ---------- flow ---------- */
  private setPhase(p: MatchPhase) { this.phase = p; this.phaseTime = 0; }

  private loadStage(n: number) {
    this.stageNo = n;
    this.stageIndex = (this.firstStage + n) % STAGES.length;
    this.terrain = new Terrain(this.stage);
    this.terrainVersion++;
    this.bullets = [];
    this.powerUp = null;
    this.freezeTimer = 0;
    this.shovelTimer = 0;
    this.fortSteel = false;
    this.clearClock = 0;
    this.tanks = this.tanks.filter((t) => t.team === 'p' && t.alive);

    // Enemy roster for this stage, scaled up for 3-4 players, shuffled (Fisher-Yates).
    const scale = 1 + ENEMY.extraPerPlayer * Math.max(0, this.players.length - 2);
    this.queue = [];
    for (const kind of ENEMY_ORDER) {
      const count = Math.round((this.stage.enemies[kind] ?? 0) * scale);
      for (let i = 0; i < count; i++) this.queue.push(kind);
    }
    for (let i = this.queue.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [this.queue[i], this.queue[j]] = [this.queue[j], this.queue[i]];
    }
    this.enemiesTotal = this.queue.length;
    this.spawnInterval = Math.max(ENEMY.minSpawnInterval, ENEMY.spawnInterval - n * ENEMY.intervalStepPerStage);
    this.spawnClock = ENEMY.firstSpawnDelay;
    this.spawnIndex = 0;

    for (const p of this.players) {
      p.stageKills = zeroKills();
      if (p.left) continue;
      const t = this.playerTank(p.seat);
      if (t && t.alive) this.placeAtSpawn(t, p.seat);
      else if (p.lives > 0) this.spawnPlayer(p);
    }
    this.setPhase('intro');
    this.emit({ k: 'sfx', n: 'intro' });
  }

  private placeAtSpawn(t: Tank, seat: number) {
    const [sx, sy] = PLAYER.spawns[seat % PLAYER.spawns.length];
    t.x = sx * TILE; t.y = sy * TILE; t.dir = 0;
    t.bulletsOut = 0; t.shield = 0; t.stun = 0; t.slideTime = 0; t.moving = false;
    t.spawnTimer = PLAYER.spawnTime;
  }

  private spawnPlayer(p: PlayerState) {
    const lv = PLAYER.levels[p.level];
    const t: Tank = {
      id: this.nextId++, team: 'p', seat: p.seat, kind: 'player', x: 0, y: 0, dir: 0,
      speed: PLAYER.speed, bulletSpeed: lv.bulletSpeed, maxBullets: lv.maxBullets, breaksSteel: lv.breaksSteel,
      hp: 1, bulletsOut: 0, shield: 0, spawnTimer: 0, stun: 0, alive: true, moving: false, bonus: false,
      turnClock: 0, fireClock: 0, stuck: 0, slideTime: 0,
    };
    this.placeAtSpawn(t, p.seat);
    this.tanks.push(t);
    p.tankId = t.id;
  }

  private applyLevel(p: PlayerState) {
    const t = this.playerTank(p.seat);
    if (!t) return;
    const lv = PLAYER.levels[p.level];
    t.bulletSpeed = lv.bulletSpeed; t.maxBullets = lv.maxBullets; t.breaksSteel = lv.breaksSteel;
  }

  /** A player left for good: their tank goes, they stay in the result (ranked last). */
  removePlayer(seat: number) {
    const p = this.players[seat];
    if (!p || p.left) return;
    p.left = true;
    const t = this.playerTank(p.seat);
    if (t && t.alive) { t.alive = false; this.emit({ k: 'fx', x: t.x + 8, y: t.y + 8, b: 1 }); }
    p.tankId = -1;
  }

  setInput(seat: number, input: PlayerInput) {
    const p = this.players[seat];
    if (p) p.input = { dir: input.dir, fire: !!input.fire };
  }

  /* ---------- the step ---------- */
  step() {
    if (this.phase === 'over') return;
    this.tick++;
    this.phaseTime += STEP;
    switch (this.phase) {
      case 'intro':
        if (this.phaseTime >= MATCH.introTime) { this.setPhase('play'); this.emit({ k: 'sfx', n: 'start' }); }
        break;
      case 'play':
        this.updatePlay(STEP);
        break;
      case 'summary':
        if (this.phaseTime >= MATCH.summaryTime) this.loadStage(this.stageNo + 1);
        break;
      case 'ending':
        this.updateWorld(STEP, false);
        if (this.phaseTime >= MATCH.endDelay) this.setPhase('over');
        break;
    }
  }

  private updatePlay(dt: number) {
    this.updateSpawner(dt);
    this.updateWorld(dt, true);

    if (this.terrain.base.destroyed) return this.end('beacon');
    if (this.playersInFight.length === 0) return this.end(this.players.every((p) => p.left) ? 'abandoned' : 'wiped');
    if (this.enemiesLeft === 0) {
      this.clearClock += dt;
      if (this.clearClock >= MATCH.clearDelay) {
        for (const p of this.playersInFight) this.addScore(p, MATCH.clearBonus);
        this.emit({ k: 'sfx', n: 'clear' });
        if (this.stageNo + 1 >= this.stageCount) this.end('victory');
        else this.setPhase('summary');
      }
    }
  }

  private end(outcome: MatchOutcome) {
    if (this.outcome) return;
    this.outcome = outcome;
    this.setPhase('ending');
    this.emit({ k: 'sfx', n: outcome === 'victory' ? 'hiscore' : 'gameover' });
  }

  /** Ends the match at once (everyone left, or the server is closing it). */
  abort() {
    if (!this.outcome) this.outcome = 'abandoned';
    this.setPhase('over');
  }

  private updateWorld(dt: number, controls: boolean) {
    for (const p of this.players) this.updatePlayer(p, dt, controls);
    for (const t of this.tanks) if (t.team === 'e') this.updateEnemy(t, dt);
    for (const b of this.bullets) if (b.alive) this.moveBullet(b, dt);
    this.bullets = this.bullets.filter((b) => b.alive);
    this.tanks = this.tanks.filter((t) => t.alive);
    this.updatePowerUps(dt);
  }

  /* ---------- tanks ---------- */
  private tickTank(t: Tank, dt: number): boolean {
    if (t.spawnTimer > 0) {
      t.spawnTimer -= dt;
      if (t.spawnTimer <= 0 && t.team === 'p') t.shield = PLAYER.shieldTime;
      return false;
    }
    if (t.shield > 0) t.shield = Math.max(0, t.shield - dt);
    return true;
  }

  private hitsTank(t: Tank, x: number, y: number) {
    for (const o of this.tanks) {
      if (o === t || !this.active(o)) continue;
      if (overlap(x, y, TILE, TILE, o.x, o.y, TILE, TILE) && !overlap(t.x, t.y, TILE, TILE, o.x, o.y, TILE, TILE)) return true;
    }
    return false;
  }

  /** Turning onto the other axis snaps to the 8px grid, which lets 16px tanks slip through 16px gaps. */
  private turn(t: Tank, dir: Dir) {
    if (dir === t.dir) return;
    if (isHorizontal(dir) !== isHorizontal(t.dir)) {
      const horiz = isHorizontal(t.dir);
      const v = horiz ? t.x : t.y;
      for (const snapped of [Math.round(v / 8) * 8, Math.floor(v / 8) * 8, Math.ceil(v / 8) * 8]) {
        const nx = horiz ? snapped : t.x, ny = horiz ? t.y : snapped;
        if (!this.terrain.blocksTank(nx, ny, TILE, TILE)) { t.x = nx; t.y = ny; break; }
      }
    }
    t.dir = dir;
  }

  /** Moves forward; false if a wall, the edge or a tank stopped it. */
  private move(t: Tank, dist: number): boolean {
    const dx = DX[t.dir], dy = DY[t.dir], s = TILE;
    let nx = t.x + dx * dist, ny = t.y + dy * dist, blocked = false;
    if (this.terrain.blocksTank(nx, ny, s, s)) {
      blocked = true;
      if (dx > 0) nx = Math.floor((nx + s) / CELL) * CELL - s;
      if (dx < 0) nx = Math.ceil(nx / CELL) * CELL;
      if (dy > 0) ny = Math.floor((ny + s) / CELL) * CELL - s;
      if (dy < 0) ny = Math.ceil(ny / CELL) * CELL;
      nx = clamp(nx, 0, FIELD - s); ny = clamp(ny, 0, FIELD - s);
      if (this.terrain.blocksTank(nx, ny, s, s)) { nx = t.x; ny = t.y; }
    }
    if (this.hitsTank(t, nx, ny)) { nx = t.x; ny = t.y; blocked = true; }
    t.x = nx; t.y = ny;
    return !blocked;
  }

  private fire(t: Tank): boolean {
    if (t.bulletsOut >= t.maxBullets) return false;
    this.bullets.push({
      id: this.nextId++, ownerId: t.id, team: t.team,
      x: t.x + 8 + DX[t.dir] * 8, y: t.y + 8 + DY[t.dir] * 8,
      dir: t.dir, speed: t.bulletSpeed, breaksSteel: t.breaksSteel, alive: true,
    });
    t.bulletsOut++;
    return true;
  }

  private updatePlayer(p: PlayerState, dt: number, controls: boolean) {
    if (p.left) return;
    const t = this.playerTank(p.seat);
    if (!t || !t.alive) {
      if (p.lives > 0 && p.respawnTimer > 0) {
        p.respawnTimer -= dt;
        if (p.respawnTimer <= 0) this.spawnPlayer(p);
      }
      return;
    }
    if (!this.tickTank(t, dt)) return;
    if (t.stun > 0) { t.stun = Math.max(0, t.stun - dt); t.moving = false; return; }
    if (!controls) { t.moving = false; return; }

    const want = p.input.dir;
    const onIce = this.terrain.isIceAt(t.x + 8, t.y + 8);
    if (want !== -1) {
      this.turn(t, want);
      this.move(t, t.speed * dt);
      t.moving = true;
      t.slideTime = onIce ? ICE_SLIDE : 0;
    } else if (t.slideTime > 0) {
      t.slideTime -= dt;
      if (!this.move(t, t.speed * dt)) t.slideTime = 0;
      t.moving = true;
    } else {
      t.moving = false;
    }

    if (p.fireClock > 0) p.fireClock -= dt;
    if (p.input.fire && p.fireClock <= 0 && this.fire(t)) {
      p.fireClock = PLAYER.fireCooldown;
      this.emit({ k: 'sfx', n: 'fire', s: p.seat });
    }
  }

  private dirToward(t: Tank, tx: number, ty: number): Dir {
    const dx = tx - (t.x + 8), dy = ty - (t.y + 8);
    const preferX = Math.abs(dx) > Math.abs(dy) ? this.rng() < 0.75 : this.rng() < 0.25;
    if (preferX && Math.abs(dx) >= 4) return dx < 0 ? 3 : 1;
    if (Math.abs(dy) >= 4) return dy < 0 ? 0 : 2;
    return dx < 0 ? 3 : 1;
  }

  private chooseDir(t: Tank, avoid: Dir | null): Dir {
    const r = this.rng();
    let d: Dir;
    if (r < AI.baseBias) d = this.dirToward(t, this.terrain.base.x + 8, this.terrain.base.y + 8);
    else if (r < AI.baseBias + AI.downBias) d = 2;
    else if (r < AI.baseBias + AI.downBias + AI.playerBias) {
      const targets = this.tanks.filter((o) => o.team === 'p' && this.active(o));
      if (targets.length) { const tgt = this.pick(targets); d = this.dirToward(t, tgt.x + 8, tgt.y + 8); } else d = this.pick(DIRS);
    } else d = this.pick(DIRS);
    if (d === avoid) d = this.pick(DIRS.filter((x) => x !== avoid));
    return d;
  }

  private updateEnemy(t: Tank, dt: number) {
    if (!this.tickTank(t, dt)) return;
    if (this.freezeTimer > 0) { t.moving = false; return; }
    t.moving = true;
    if (this.move(t, t.speed * dt)) t.stuck = 0;
    else {
      t.stuck += dt;
      if (t.stuck > AI.stuckTurn) {
        t.stuck = 0;
        if (this.rng() < 0.5) this.fire(t); // shoot the obstacle first half the time (digs through brick)
        this.turn(t, this.chooseDir(t, t.dir));
      }
    }
    t.turnClock -= dt;
    if (t.turnClock <= 0) { t.turnClock = this.rand(AI.turnMin, AI.turnMax); this.turn(t, this.chooseDir(t, null)); }
    t.fireClock -= dt;
    if (t.fireClock <= 0) { t.fireClock = this.rand(AI.fireMin, AI.fireMax); this.fire(t); }
  }

  private updateSpawner(dt: number) {
    const maxOn = ENEMY.maxOnScreenBase + this.players.length;
    if (this.queue.length === 0 || this.tanks.filter((t) => t.team === 'e').length >= maxOn) return;
    this.spawnClock -= dt;
    if (this.spawnClock > 0) return;
    const cols = ENEMY.spawnColumns;
    const x = cols[this.spawnIndex % cols.length] * TILE, y = 0;
    for (const t of this.tanks) if (t.alive && overlap(x, y, TILE, TILE, t.x, t.y, TILE, TILE)) return;
    const kind = this.queue.shift()!;
    const def = ENEMY_TYPES[kind];
    this.tanks.push({
      id: this.nextId++, team: 'e', seat: -1, kind, x, y, dir: 2,
      speed: def.speed, bulletSpeed: def.bulletSpeed, maxBullets: 1, breaksSteel: false,
      hp: def.hp, bulletsOut: 0, shield: 0, spawnTimer: ENEMY.spawnTime, stun: 0, alive: true, moving: false,
      bonus: BONUS.flashingAt.includes(this.spawnIndex + 1),
      turnClock: this.rand(AI.turnMin, AI.turnMax), fireClock: this.rand(AI.fireMin, AI.fireMax), stuck: 0, slideTime: 0,
    });
    this.spawnIndex++;
    this.spawnClock = this.spawnInterval;
  }

  /* ---------- damage ---------- */
  private addScore(p: PlayerState, n: number) {
    p.score += n;
    while (p.score >= p.nextLifeAt) {
      p.nextLifeAt += PLAYER.extraLifeEvery;
      p.lives++;
      this.emit({ k: 'sfx', n: 'life', s: p.seat });
    }
  }

  private hitPlayer(t: Tank, by: Tank | undefined, byTeam: 'p' | 'e') {
    if (byTeam === 'p') {
      // Friendly fire never kills: it stuns the teammate for a moment.
      if (t.shield <= 0) { t.stun = MATCH.friendlyStun; this.emit({ k: 'sfx', n: 'hit', s: t.seat }); }
      return;
    }
    if (t.shield > 0) return;
    const p = this.players[t.seat];
    t.alive = false;
    p.lives--;
    p.level = 0;
    p.tankId = -1;
    p.respawnTimer = PLAYER.respawnDelay;
    this.emit({ k: 'fx', x: t.x + 8, y: t.y + 8, b: 1 });
    this.emit({ k: 'sfx', n: 'boom' });
    void by;
  }

  private hitEnemy(t: Tank, by: Tank | undefined, byTeam: 'p' | 'e') {
    if (byTeam !== 'p') return; // enemies don't hurt each other
    if (t.bonus) { t.bonus = false; this.spawnPowerUp(); }
    t.hp--;
    if (t.hp > 0) { this.emit({ k: 'sfx', n: ENEMY_TYPES[t.kind as EnemyKind].hpColors ? 'armor' : 'hit' }); return; }
    this.destroyEnemy(t, by && by.team === 'p' ? this.players[by.seat] : undefined);
  }

  private destroyEnemy(t: Tank, killer: PlayerState | undefined) {
    if (!t.alive) return;
    t.alive = false;
    this.emit({ k: 'fx', x: t.x + 8, y: t.y + 8, b: 1 });
    this.emit({ k: 'sfx', n: 'boom' });
    if (killer) {
      const kind = t.kind as EnemyKind, score = ENEMY_TYPES[kind].score;
      killer.kills[kind]++;
      killer.stageKills[kind]++;
      this.addScore(killer, score);
      this.emit({ k: 'pop', x: t.x + 8, y: t.y + 8, v: score });
    }
  }

  private destroyBase() {
    if (this.terrain.base.destroyed) return;
    this.terrain.base.destroyed = true;
    this.emit({ k: 'fx', x: this.terrain.base.x + 8, y: this.terrain.base.y + 8, b: 1 });
    this.emit({ k: 'sfx', n: 'baseBoom' });
  }

  /* ---------- bullets ---------- */
  private killBullet(b: Bullet) {
    if (!b.alive) return;
    b.alive = false;
    const owner = this.tankById(b.ownerId);
    if (owner) owner.bulletsOut = Math.max(0, owner.bulletsOut - 1);
  }

  /** Moves in steps of at most 2px so fast bullets never skip a wall. */
  private moveBullet(b: Bullet, dt: number) {
    let dist = b.speed * dt;
    while (dist > 0 && b.alive) {
      const s = Math.min(2, dist);
      dist -= s;
      b.x += DX[b.dir] * s;
      b.y += DY[b.dir] * s;
      this.resolveBullet(b);
    }
  }

  private resolveBullet(b: Bullet) {
    const s = BULLET_SIZE, h = s / 2;
    const owner = this.tankById(b.ownerId);
    const ownerSeat = owner && owner.team === 'p' ? owner.seat : undefined;
    if (b.x - h < 0 || b.y - h < 0 || b.x + h > FIELD || b.y + h > FIELD) {
      this.killBullet(b);
      this.emit({ k: 'fx', x: clamp(b.x, 0, FIELD), y: clamp(b.y, 0, FIELD), b: 0 });
      if (ownerSeat !== undefined) this.emit({ k: 'sfx', n: 'steel', s: ownerSeat });
      return;
    }
    const hit = this.terrain.bulletHit(b);
    if (hit) {
      this.killBullet(b);
      this.emit({ k: 'fx', x: b.x, y: b.y, b: 0 });
      if (hit.base) return this.destroyBase();
      if (ownerSeat !== undefined || hit.brick) this.emit({ k: 'sfx', n: hit.brick ? 'brick' : 'steel', s: hit.brick ? undefined : ownerSeat });
      return;
    }
    for (const t of this.tanks) {
      if (!this.active(t) || t.id === b.ownerId) continue;
      if (t.team === 'e' && b.team === 'e') continue; // enemy shells pass through enemies
      if (overlap(b.x - h, b.y - h, s, s, t.x, t.y, TILE, TILE)) {
        this.killBullet(b);
        if (t.team === 'p') this.hitPlayer(t, owner, b.team);
        else this.hitEnemy(t, owner, b.team);
        return;
      }
    }
    for (const o of this.bullets) {
      if (o === b || !o.alive || o.team === b.team) continue;
      if (overlap(b.x - h, b.y - h, s, s, o.x - h, o.y - h, s, s)) {
        this.killBullet(b); this.killBullet(o);
        this.emit({ k: 'fx', x: b.x, y: b.y, b: 0 });
        return;
      }
    }
  }

  /* ---------- power-ups ---------- */
  private spawnPowerUp() {
    const weights = POWERUPS.weights;
    const total = POWERUP_KINDS.reduce((a, k) => a + Math.max(0, weights[k]), 0);
    let r = this.rng() * total, kind: PowerUpKind = POWERUP_KINDS[0];
    for (const k of POWERUP_KINDS) { if ((r -= Math.max(0, weights[k])) < 0) { kind = k; break; } }
    const base = this.terrain.base;
    let x = 0, y = 0;
    for (let tries = 0; tries < 60; tries++) {
      x = Math.floor(this.rng() * 25) * 8;
      y = Math.floor(this.rng() * 24) * 8;
      if (overlap(x, y, 16, 16, base.x - 16, base.y - 16, 48, 32)) continue;
      if (!this.terrain.forCells(x, y, 16, 16, (t) => t === T.WATER || t === T.STEEL)) break;
    }
    this.powerUp = { id: this.nextId++, kind, x, y, life: POWERUPS.lifetime };
    this.emit({ k: 'sfx', n: 'bonus' });
  }

  private buildFort(type: number) {
    if (this.terrain.base.destroyed) return;
    const live = this.tanks.filter((t) => t.alive);
    for (const i of this.terrain.fortCells) {
      const cx = i % CELLS, cy = Math.floor(i / CELLS);
      if (live.some((t) => overlap(cx * CELL, cy * CELL, CELL, CELL, t.x, t.y, TILE, TILE))) continue;
      this.terrain.set(cx, cy, type);
    }
    this.fortSteel = type === T.STEEL;
  }

  private collect(pu: PowerUp, p: PlayerState, t: Tank) {
    this.powerUp = null;
    this.addScore(p, POWERUPS.score);
    this.emit({ k: 'pop', x: pu.x + 8, y: pu.y + 8, v: POWERUPS.score });
    this.emit({ k: 'pu', s: p.seat, n: pu.kind });
    switch (pu.kind) {
      case 'star': p.level = Math.min(p.level + 1, PLAYER.levels.length - 1); this.applyLevel(p); break;
      case 'helmet': t.shield = Math.max(t.shield, POWERUPS.helmetTime); break;
      case 'clock': this.freezeTimer = POWERUPS.clockTime; break;
      case 'shovel': this.shovelTimer = POWERUPS.shovelTime; this.buildFort(T.STEEL); break;
      case 'tank': p.lives++; break;
      case 'grenade':
        for (const e of this.tanks) if (e.team === 'e' && e.alive) this.destroyEnemy(e, undefined);
        break;
    }
  }

  private updatePowerUps(dt: number) {
    if (this.freezeTimer > 0) this.freezeTimer = Math.max(0, this.freezeTimer - dt);
    if (this.shovelTimer > 0) {
      this.shovelTimer -= dt;
      if (this.shovelTimer <= 0) { this.shovelTimer = 0; this.buildFort(T.BRICK); }
      else if (this.shovelTimer < POWERUPS.shovelWarn) {
        const steel = Math.floor(this.shovelTimer * 4) % 2 === 0;
        if (steel !== this.fortSteel) this.buildFort(steel ? T.STEEL : T.BRICK);
      }
    }
    const pu = this.powerUp;
    if (!pu) return;
    pu.life -= dt;
    if (pu.life <= 0) { this.powerUp = null; return; }
    for (const t of this.tanks) {
      if (t.team !== 'p' || !this.active(t)) continue;
      if (overlap(pu.x + 2, pu.y + 2, 12, 12, t.x, t.y, TILE, TILE)) return this.collect(pu, this.players[t.seat], t);
    }
  }

  /* ---------- ranking ---------- */
  /**
   * Final places: players still in the match by score (higher first), then players who left or
   * forfeited, by score. Equal scores share a place (1, 2, 2, 4).
   */
  ranking(): { seat: number; rank: number }[] {
    const key = (p: PlayerState) => (p.left || p.forfeit ? 0 : 1e12) + p.score;
    return this.players.map((p) => ({ seat: p.seat, rank: 1 + this.players.filter((o) => key(o) > key(p)).length }));
  }
}
