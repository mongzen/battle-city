import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CELL, CELLS, ENEMY, MATCH, PLAYER, STAGES, STEP, TILE } from './constants.ts';
import { Match, T, Terrain, validateStage, type Rng } from './rules.ts';
import { decodeTerrain, encodeSnapshot, encodeTerrain } from './encode.ts';

/** Seeded RNG (mulberry32) so every test run is the same. */
function seeded(seed: number): Rng {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const newMatch = (players = 2, opts: Partial<{ stages: number; first: number; seed: number }> = {}) =>
  new Match({ seats: Array.from({ length: players }, (_, i) => ({ name: `P${i}` })), firstStage: opts.first ?? 0, stages: opts.stages ?? 1, rng: seeded(opts.seed ?? 1) });

const run = (m: Match, seconds: number) => { for (let i = 0; i < seconds / STEP; i++) m.step(); };
const toPlay = (m: Match) => { while (m.phase === 'intro') m.step(); };

test('every stage map is 13x13 with known characters and kinds', () => {
  for (const s of STAGES) assert.deepEqual(validateStage(s), [], s.name);
});

test('terrain: beacon, wall and all spawns are placed and clear', () => {
  for (const s of STAGES) {
    const t = new Terrain(s);
    assert.equal(t.get(t.base.x / CELL, t.base.y / CELL), T.BASE);
    assert.equal(t.fortCells.length, 8 * 6 - 4 * 4); // 8px ring on three sides around a 16px beacon
    for (const i of t.fortCells) assert.equal(t.cells[i], T.BRICK);
    for (const [sx, sy] of PLAYER.spawns) assert.equal(t.blocksTank(sx * TILE, sy * TILE, TILE, TILE), false, `${s.name} spawn ${sx}`);
    for (const c of ENEMY.spawnColumns) assert.equal(t.blocksTank(c * TILE, 0, TILE, TILE), false);
  }
});

test('terrain encodes and decodes losslessly', () => {
  const t = new Terrain(STAGES[3]);
  const s = encodeTerrain(t.cells);
  assert.equal(s.length, CELLS * CELLS);
  assert.deepEqual(decodeTerrain(s), t.cells);
});

test('players spawn at their own spawn points with lives', () => {
  const m = newMatch(4);
  assert.equal(m.tanks.length, 4);
  for (const p of m.players) {
    const t = m.playerTank(p.seat)!;
    assert.deepEqual([t.x, t.y], [PLAYER.spawns[p.seat][0] * TILE, PLAYER.spawns[p.seat][1] * TILE]);
    assert.equal(p.lives, PLAYER.lives);
  }
});

test('more players means more enemies per stage', () => {
  const two = newMatch(2), four = newMatch(4);
  assert.equal(two.enemiesTotal, 20);
  assert.equal(four.enemiesTotal, 30);
});

test('intro then play; enemies arrive and never exceed the on-screen cap', () => {
  const m = newMatch(2);
  assert.equal(m.phase, 'intro');
  toPlay(m);
  assert.equal(m.phase, 'play');
  let maxSeen = 0;
  for (let i = 0; i < 60 * 30; i++) {
    m.step();
    maxSeen = Math.max(maxSeen, m.tanks.filter((t) => t.team === 'e').length);
  }
  assert.ok(maxSeen >= 1);
  assert.ok(maxSeen <= ENEMY.maxOnScreenBase + 2);
});

test('a player moves with input and stops at the field edge', () => {
  const m = newMatch(2);
  toPlay(m);
  run(m, PLAYER.spawnTime + 0.1);
  const t = m.playerTank(0)!;
  const y0 = t.y;
  m.setInput(0, { dir: 0, fire: false });
  run(m, 0.5);
  assert.ok(t.y < y0, 'moved up');
  m.setInput(0, { dir: 2, fire: false });
  run(m, 5);
  assert.equal(t.y, 12 * TILE, 'stopped at the bottom edge');
});

test('a shot breaks bricks in front of the tank', () => {
  const m = newMatch(2);
  toPlay(m);
  run(m, PLAYER.spawnTime + 0.1);
  // Put a brick wall right above player 0 and fire.
  const t = m.playerTank(0)!;
  m.terrain.fillPx(t.x, t.y - 16, t.x + 16, t.y - 8, T.BRICK);
  m.setInput(0, { dir: -1, fire: true });
  m.step();
  m.setInput(0, { dir: -1, fire: false });
  run(m, 0.3);
  let empty = 0;
  m.terrain.forCells(t.x, t.y - 16, 16, 8, (c) => { if (c === T.EMPTY) empty++; });
  assert.ok(empty >= 4, `some brick removed (${empty})`);
});

test('friendly fire stuns but never kills', () => {
  const m = newMatch(2);
  toPlay(m);
  run(m, PLAYER.spawnTime + PLAYER.shieldTime + 0.1);
  const a = m.playerTank(0)!, b = m.playerTank(1)!;
  // Line them up: a at (b.x - 32, b.y) facing right.
  m.terrain.fillPx(0, b.y, 208, b.y + 16, T.EMPTY);
  a.x = b.x - 40; a.y = b.y; a.dir = 1;
  m.setInput(0, { dir: -1, fire: true });
  m.step();
  m.setInput(0, { dir: -1, fire: false });
  run(m, 0.4);
  assert.ok(b.alive);
  assert.ok(b.stun > 0, 'stunned');
  assert.equal(m.players[1].lives, PLAYER.lives);
});

test('killing an enemy scores for the shooter only', () => {
  const m = newMatch(2);
  toPlay(m);
  run(m, 3);
  const e = m.tanks.find((t) => t.team === 'e' && t.spawnTimer <= 0);
  assert.ok(e, 'an enemy is on the field');
  m.freezeTimer = 100; // hold it still
  const t = m.playerTank(0)!;
  t.shield = 100;
  // Teleport the player right under the enemy, facing up, with a clear lane.
  m.terrain.fillPx(e.x, e.y, e.x + 16, e.y + 64, T.EMPTY);
  t.x = e.x; t.y = e.y + 40; t.dir = 0;
  e.hp = 1; e.bonus = false;
  m.setInput(0, { dir: -1, fire: true });
  m.step();
  m.setInput(0, { dir: -1, fire: false });
  run(m, 0.5);
  assert.equal(e.alive, false);
  assert.ok(m.players[0].score >= 100);
  assert.equal(m.players[1].score, 0);
});

test('destroying the beacon ends the match', () => {
  const m = newMatch(2);
  toPlay(m);
  m.terrain.fillPx(m.terrain.base.x - 8, m.terrain.base.y - 8, m.terrain.base.x + 24, m.terrain.base.y, T.EMPTY);
  // An enemy-team bullet heading straight down onto the beacon.
  m.bullets.push({ id: 9999, ownerId: -1, team: 'e', x: m.terrain.base.x + 8, y: m.terrain.base.y - 20, dir: 2, speed: 200, breaksSteel: false, alive: true });
  run(m, 0.5);
  assert.equal(m.terrain.base.destroyed, true);
  assert.equal(m.outcome, 'beacon');
  run(m, MATCH.endDelay + 0.1);
  assert.equal(m.phase, 'over');
});

test('clearing the last enemy of the last stage is a victory with a clear bonus', () => {
  const m = newMatch(2, { stages: 1 });
  toPlay(m);
  m.queue = [];
  m.tanks = m.tanks.filter((t) => t.team === 'p');
  run(m, MATCH.clearDelay + 0.1);
  assert.equal(m.outcome, 'victory');
  for (const p of m.players) assert.equal(p.score, MATCH.clearBonus);
});

test('clearing a stage that is not the last moves on to the next stage', () => {
  const m = newMatch(2, { stages: 2, first: 4 });
  toPlay(m);
  m.queue = [];
  m.tanks = m.tanks.filter((t) => t.team === 'p');
  run(m, MATCH.clearDelay + 0.1);
  assert.equal(m.phase, 'summary');
  run(m, MATCH.summaryTime + 0.1);
  assert.equal(m.phase, 'intro');
  assert.equal(m.stageNo, 1);
  assert.equal(m.stageIndex, 5);
});

test('everyone out of lives ends the match', () => {
  const m = newMatch(2);
  toPlay(m);
  for (const p of m.players) p.lives = 0;
  for (const t of m.tanks) if (t.team === 'p') t.alive = false;
  m.step();
  assert.equal(m.outcome, 'wiped');
});

test('ranking: higher score first, ties share, leavers last', () => {
  const m = newMatch(4);
  m.players[0].score = 500;
  m.players[1].score = 900;
  m.players[2].score = 500;
  m.players[3].score = 5000;
  m.removePlayer(3);
  const r = Object.fromEntries(m.ranking().map((e) => [e.seat, e.rank]));
  assert.deepEqual(r, { 1: 1, 0: 2, 2: 2, 3: 4 });
});

test('same seed and inputs give the same match', () => {
  const a = newMatch(3, { seed: 42 }), b = newMatch(3, { seed: 42 });
  for (let i = 0; i < 60 * 20; i++) {
    const inp = { dir: (Math.floor(i / 50) % 4) as 0 | 1 | 2 | 3, fire: i % 30 === 0 };
    a.setInput(0, inp); b.setInput(0, inp);
    a.step(); b.step();
  }
  assert.deepEqual(encodeSnapshot(a, [], [], () => true), encodeSnapshot(b, [], [], () => true));
});

test('a long random match never puts a tank inside a wall or off the field', () => {
  const m = newMatch(4, { stages: 6, seed: 7 });
  const rng = seeded(99);
  for (let i = 0; i < 60 * 120 && m.phase !== 'over'; i++) {
    if (i % 20 === 0) for (const p of m.players) m.setInput(p.seat, { dir: (Math.floor(rng() * 5) - 1) as -1 | 0 | 1 | 2 | 3, fire: rng() < 0.5 });
    m.step();
    for (const t of m.tanks) {
      assert.ok(t.x >= 0 && t.y >= 0 && t.x <= 192 && t.y <= 192, 'on the field');
      if (t.spawnTimer <= 0) assert.equal(m.terrain.blocksTank(t.x, t.y, 16, 16), false, `tank ${t.id} inside terrain at ${t.x},${t.y}`);
    }
  }
});
