/* =====================================================================
 *  The match on the client: keeps the snapshots from the server, draws the world
 *  ~90 ms in the past so everything moves smoothly between snapshots (interpolation),
 *  plays the server's events (sounds, explosions, score popups) as they come due,
 *  and keeps the HUD up to date. It never decides anything: the server does.
 * ===================================================================== */
import { ENEMY_ORDER, INTERP_DELAY_MS, MATCH, SIM_HZ, STAGES, type EnemyKind } from '../../shared/constants.ts';
import { decodeTerrain } from '../../shared/encode.ts';
import { EMOTES, KIND_CODES, TANK_FLAG, type SeatInfo, type ServerMsg, type Snapshot } from '../../shared/protocol.ts';
import { audio } from './audio.ts';
import type { DrawTank, World } from './render/scene.ts';

const $ = (id: string) => document.getElementById(id)!;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

interface Buffered { snap: Snapshot; applied: boolean }

export class GameView {
  seats: SeatInfo[] = [];
  you = -1;
  stages = 1;
  private buf: Buffered[] = [];
  private renderTick = -1;
  private lastBanner = '';
  private lastHud = '';
  private emoteUntil = new Map<number, { e: number; until: number }>();
  active = false;

  constructor(private world: World) {}

  start(msg: Extract<ServerMsg, { t: 'start' }>) {
    this.seats = msg.seats;
    this.you = msg.you;
    this.stages = msg.stages;
    this.buf = [];
    this.renderTick = -1;
    this.lastBanner = '';
    this.lastHud = '';
    this.active = true;
    this.world.clear();
    this.world.setBeacon(false);
    $('hud').classList.remove('hidden');
    $('spectate').classList.add('hidden');
  }

  stop() {
    this.active = false;
    $('hud').classList.add('hidden');
    $('banner').classList.add('hidden');
    audio.engine('off');
  }

  terrain(msg: Extract<ServerMsg, { t: 'terrain' }>) {
    // Changes still buffered belong to the old map: drop them.
    for (const b of this.buf) b.snap.tc = [];
    this.world.setTerrain(decodeTerrain(msg.cells));
    this.world.setStage(msg.si);
    this.world.setBeacon(false);
  }

  snapshot(s: Snapshot) {
    this.buf.push({ snap: s, applied: false });
    if (this.buf.length > 60) this.buf.splice(0, this.buf.length - 60);
  }

  emote(memberId: number, e: number) {
    const seat = this.seats.find((s) => s.id === memberId)?.seat;
    if (seat === undefined) return;
    this.emoteUntil.set(seat, { e, until: performance.now() + 2500 });
    this.lastHud = '';
    audio.play('emote');
  }

  /** Called every animation frame. */
  frame(dt: number) {
    if (!this.active || this.buf.length === 0) return;
    const latest = this.buf[this.buf.length - 1].snap.k;
    const target = latest - (INTERP_DELAY_MS / 1000) * SIM_HZ;
    if (this.renderTick < 0 || Math.abs(target - this.renderTick) > SIM_HZ / 2) this.renderTick = target;
    else this.renderTick += dt * SIM_HZ + (target - this.renderTick) * 0.08;

    // Apply events and terrain changes that are now due.
    for (const b of this.buf) {
      if (b.applied || b.snap.k > this.renderTick) continue;
      b.applied = true;
      this.world.changeTerrain(b.snap.tc);
      this.playEvents(b.snap);
    }
    // a = last snapshot at or before renderTick, b = the one after
    let ai = 0;
    for (let i = 0; i < this.buf.length; i++) if (this.buf[i].snap.k <= this.renderTick) ai = i;
    const a = this.buf[ai].snap, b = this.buf[ai + 1]?.snap ?? a;
    const alpha = b.k > a.k ? Math.max(0, Math.min(1, (this.renderTick - a.k) / (b.k - a.k))) : 0;
    // keep a little history only
    if (ai > 2) this.buf.splice(0, ai - 2);

    this.drawSnap(a, b, alpha);
    this.updateHud(a);
  }

  private drawSnap(a: Snapshot, b: Snapshot, alpha: number) {
    const lerp = (x: number, y: number) => (Math.abs(y - x) > 24 ? y : x + (y - x) * alpha);
    const next = new Map(b.tk.map((t) => [t[0], t]));
    const tanks: DrawTank[] = a.tk.map((t) => {
      const n = next.get(t[0]);
      const [id, x, y, dir, kindCode, seat, hp, f] = t;
      const kind = KIND_CODES[kindCode] ?? 'basic';
      const seatInfo = kind === 'player' ? this.seats[seat] : undefined;
      return {
        id, x: n ? lerp(x, n[1]) : x, y: n ? lerp(y, n[2]) : y, dir: n && alpha > 0.5 ? n[3] : dir, kind, seat, hp,
        spawning: !!(f & TANK_FLAG.spawning), shield: !!(f & TANK_FLAG.shield), moving: !!(f & TANK_FLAG.moving),
        bonus: !!(f & TANK_FLAG.bonus), stunned: !!(f & TANK_FLAG.stunned), frozen: !!(f & TANK_FLAG.frozen),
        color: seatInfo?.color ?? '#ffffff',
        label: seatInfo ? (seat === this.you ? `▼ ${seatInfo.name}` : seatInfo.name) : undefined,
      };
    });
    this.world.setTanks(tanks, Math.floor(this.renderTick));
    const nb = new Map(b.bl.map((x) => [x[0], x]));
    this.world.setBullets(a.bl.map(([id, x, y, dir, team]) => {
      const n = nb.get(id);
      return { id, x: n ? lerp(x, n[1]) : x, y: n ? lerp(y, n[2]) : y, dir, team };
    }));
    this.world.setPowerUp(a.pu ? { id: a.pu[0], kind: a.pu[1], x: a.pu[2], y: a.pu[3], blink: a.pu[4] === 1 } : null);
    this.world.setBeacon(a.bd === 1);

    const me = a.tk.find((t) => KIND_CODES[t[4]] === 'player' && t[5] === this.you);
    audio.engine(a.ph === 'play' && me && !(me[7] & TANK_FLAG.spawning) ? (me[7] & TANK_FLAG.moving ? 'move' : 'idle') : 'off');
  }

  private playEvents(s: Snapshot) {
    for (const e of s.ev) {
      if (e.k === 'sfx') { if (e.s === undefined || e.s === this.you) audio.play(e.n); }
      else if (e.k === 'fx') this.world.explode(e.x, e.y, e.b === 1);
      else if (e.k === 'pop') this.world.popup(e.x, e.y, String(e.v));
      else if (e.k === 'pu') {
        audio.play('powerup');
        if (e.n === 'clock') audio.play('freeze');
        if (e.n === 'shovel') audio.play('shovel');
        if (e.n === 'grenade') audio.play('grenade');
        if (e.n === 'tank' && e.s === this.you) audio.play('life');
      }
    }
  }

  /* ---------- HUD ---------- */
  private updateHud(s: Snapshot) {
    const stage = STAGES[s.si];
    const now = performance.now();
    for (const [seat, v] of this.emoteUntil) if (v.until < now) { this.emoteUntil.delete(seat); this.lastHud = ''; }
    const key = JSON.stringify([s.sn, s.si, s.el, s.fz, s.pl, this.you, [...this.emoteUntil.keys()]]);
    if (key !== this.lastHud) {
      this.lastHud = key;
      $('hud-stage').textContent = `STAGE ${s.sn + 1}/${this.stages} · ${stage.name}`;
      $('hud-enemies').textContent = `⛟ ${s.el} left`;
      $('hud-freeze').classList.toggle('hidden', !s.fz);
      $('hud-players').innerHTML = this.seats
        .map((seat) => {
          const p = s.pl[seat.seat];
          if (!p) return '';
          const [score, lives, level, kills, online, left] = p;
          const em = this.emoteUntil.get(seat.seat);
          const tags = [seat.bot ? 'BOT' : '', !online && !seat.bot ? 'offline' : '', left ? 'left' : ''].filter(Boolean).join(' · ');
          return `<div class="pcard ${seat.seat === this.you ? 'me' : ''} ${lives <= 0 || left ? 'out' : ''}" style="--c:${seat.color}">
            <div class="n">${esc(seat.name)}${seat.seat === this.you ? ' (you)' : ''}${em ? `<span class="bubble">${EMOTES[em.e]}</span>` : ''}</div>
            <div class="s">${score.toLocaleString()}</div>
            <div class="m">♥ ${Math.max(0, lives)} · ${'★'.repeat(level) || '☆'} · ${kills} kills${tags ? ` · ${tags}` : ''}</div>
          </div>`;
        })
        .join('');
      const mine = s.pl[this.you];
      const myTank = s.tk.some((t) => KIND_CODES[t[4]] === 'player' && t[5] === this.you);
      $('spectate').classList.toggle('hidden', !(mine && mine[1] <= 0 && !myTank && s.ph === 'play'));
    }

    // Banner: stage intro, stage summary, match end
    let banner = '';
    if (s.ph === 'intro') banner = `<div class="big">STAGE ${s.sn + 1}</div><div class="sub">${esc(stage.name)} · ${s.et} enemy tanks</div>`;
    else if (s.ph === 'summary') {
      banner = `<div class="big">STAGE CLEAR</div><div class="sub">+${MATCH.clearBonus} to everyone still fighting</div>`;
    } else if (s.ph === 'ending' || s.ph === 'over') {
      banner = s.bd ? `<div class="big" style="color:var(--danger)">BEACON LOST</div>` : s.el === 0 ? `<div class="big" style="color:var(--teal)">VICTORY</div>` : `<div class="big" style="color:var(--danger)">GAME OVER</div>`;
    }
    if (banner !== this.lastBanner) {
      this.lastBanner = banner;
      $('banner').innerHTML = banner;
      $('banner').classList.toggle('hidden', !banner);
    }
  }
}

export const killsTable = (kills: Record<EnemyKind, number>) => ENEMY_ORDER.map((k) => kills[k]).join(' / ');
