/* =====================================================================
 *  Menu, Create Room, the room (lobby) screen, the platform waiting screen and the result screen.
 *  Plain DOM, no framework. Every button only sends a request; the server's `room` message
 *  is what changes the screen.
 * ===================================================================== */
import { MAX_PLAYERS, MIN_PLAYERS, NAME_MAX, PLAYER, STAGES } from '../../shared/constants.ts';
import { EMOTES, type PlayerInfo, type RoomOpts, type ServerMsg } from '../../shared/protocol.ts';
import { killsTable } from './game.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export type Screen = 'menu' | 'create' | 'room' | 'wait' | 'result' | 'none';
const SCREENS: Screen[] = ['menu', 'create', 'room', 'wait', 'result'];

export function show(screen: Screen) {
  for (const s of SCREENS) $(`screen-${s}`).classList.toggle('hidden', s !== screen);
}

let toastTimer = 0;
export function toast(msg: string) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.add('hidden'), 3500);
}

/* ---------- saved profile ---------- */
const PROFILE_KEY = 'brickfront.profile';
export function loadProfile(): { name: string; avatar: number } {
  try {
    const v = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? '{}');
    return { name: typeof v.name === 'string' ? v.name.slice(0, NAME_MAX) : '', avatar: Number.isInteger(v.avatar) ? v.avatar % PLAYER.colors.length : 0 };
  } catch {
    return { name: '', avatar: 0 };
  }
}
export function saveProfile(p: { name: string; avatar: number }) {
  try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch { /* storage blocked */ }
}
/** Trims, strips < >, max 14 characters. Empty = the server picks Guest####. */
export const cleanTypedName = (s: string) => s.replace(/[<>]/g, '').trim().slice(0, NAME_MAX);

export function renderSwatches(el: HTMLElement, selected: number, onPick: (i: number) => void) {
  el.innerHTML = PLAYER.colors.map((c, i) => `<button class="swatch ${i === selected ? 'sel' : ''}" style="background:${c}" data-i="${i}" aria-label="colour ${i + 1}"></button>`).join('');
  el.querySelectorAll<HTMLButtonElement>('button').forEach((b) => (b.onclick = () => onPick(Number(b.dataset.i))));
}

/* ---------- room options form (Create Room and the host's settings) ---------- */
export function renderOpts(el: HTMLElement, opts: RoomOpts, editable: boolean, onChange: (o: RoomOpts) => void, minSeats = MIN_PLAYERS) {
  const stageOptions = [`<option value="-1">Random</option>`, ...STAGES.map((s, i) => `<option value="${i}">${i + 1}. ${esc(s.name)}</option>`)].join('');
  const seatOptions = Array.from({ length: MAX_PLAYERS - MIN_PLAYERS + 1 }, (_, i) => MIN_PLAYERS + i)
    .map((n) => `<option value="${n}" ${n < minSeats ? 'disabled' : ''}>${n} tanks</option>`).join('');
  const stagesOptions = STAGES.map((_, i) => `<option value="${i + 1}">${i + 1} stage${i ? 's' : ''}</option>`).join('');
  el.innerHTML = `<div class="opts">
    <label class="field"><span>Seats</span><select data-k="seats" ${editable ? '' : 'disabled'}>${seatOptions}</select></label>
    <label class="field"><span>Length</span><select data-k="stages" ${editable ? '' : 'disabled'}>${stagesOptions}</select></label>
    <label class="field"><span>First stage</span><select data-k="first" ${editable ? '' : 'disabled'}>${stageOptions}</select></label>
    <label class="field"><span>Who can join</span><select data-k="pub" ${editable ? '' : 'disabled'}><option value="1">Public (Quick Play)</option><option value="0">Private (code only)</option></select></label>
  </div>`;
  const get = (k: string) => el.querySelector<HTMLSelectElement>(`select[data-k="${k}"]`)!;
  get('seats').value = String(opts.seats);
  get('stages').value = String(opts.stages);
  get('first').value = String(opts.first);
  get('pub').value = opts.pub ? '1' : '0';
  el.querySelectorAll('select').forEach((s) => (s.onchange = () => onChange({
    seats: Number(get('seats').value), stages: Number(get('stages').value), first: Number(get('first').value), pub: get('pub').value === '1',
  })));
}

/* ---------- room screen ---------- */
export interface RoomHandlers {
  ready(v: boolean): void;
  start(): void;
  addBot(): void;
  kick(id: number): void;
  opts(o: RoomOpts): void;
  avatar(i: number): void;
  emote(e: number): void;
}

export function renderRoom(msg: Extract<ServerMsg, { t: 'room' }>, you: number, h: RoomHandlers) {
  const me = msg.players.find((p) => p.id === you);
  const isHost = msg.host === you;
  $('room-code').textContent = msg.code;
  const seats: (PlayerInfo | null)[] = [...msg.players];
  while (seats.length < msg.opts.seats) seats.push(null);
  $('room-seats').innerHTML = seats.map((p) => {
    if (!p) return `<li class="empty"><span class="dot" style="background:#2a2f4d"></span><span class="name">Open seat</span></li>`;
    const tags = [p.id === msg.host ? '👑 host' : '', p.bot ? 'bot' : '', !p.online ? 'reconnecting…' : '', p.id === you ? 'you' : ''].filter(Boolean).join(' · ');
    const kick = isHost && p.id !== you ? `<button class="mini" data-kick="${p.id}">${p.bot ? 'Remove' : 'Kick'}</button>` : '';
    return `<li data-id="${p.id}"><span class="dot" style="background:${PLAYER.colors[p.avatar % PLAYER.colors.length]}"></span>
      <span class="name">${esc(p.name)} <span class="tag">${tags}</span></span>
      ${p.ready || p.bot || p.id === msg.host ? '<span class="ok">✔ ready</span>' : '<span class="tag">not ready</span>'}${kick}</li>`;
  }).join('');
  $('room-seats').querySelectorAll<HTMLButtonElement>('[data-kick]').forEach((b) => (b.onclick = () => h.kick(Number(b.dataset.kick))));

  renderOpts($('room-opts'), msg.opts, isHost, h.opts, msg.players.length);
  renderSwatches($('room-swatches'), me?.avatar ?? 0, h.avatar);

  const cd = $('room-countdown');
  cd.classList.toggle('hidden', !msg.startsIn);
  cd.textContent = msg.startsIn ? `Starting in ${msg.startsIn}s… empty seats get bots.` : '';

  const ready = $('btn-ready') as HTMLButtonElement;
  ready.classList.toggle('hidden', isHost);
  ready.textContent = me?.ready ? 'Ready ✔' : 'Ready';
  ready.classList.toggle('on', !!me?.ready);
  ready.onclick = () => h.ready(!me?.ready);

  const notReady = msg.players.filter((p) => !p.ready && !p.bot && p.id !== msg.host);
  const start = $('btn-start') as HTMLButtonElement;
  start.classList.toggle('hidden', !isHost);
  start.disabled = msg.players.length < MIN_PLAYERS || notReady.length > 0;
  start.textContent = msg.players.length < MIN_PLAYERS ? `Start (need ${MIN_PLAYERS})` : notReady.length ? 'Waiting for ready…' : 'Start';
  start.onclick = h.start;
  const addBot = $('btn-addbot') as HTMLButtonElement;
  addBot.classList.toggle('hidden', !isHost);
  addBot.disabled = msg.players.length >= msg.opts.seats;
  addBot.onclick = h.addBot;

  $('room-emotes').innerHTML = EMOTES.map((e, i) => `<button data-e="${i}">${e}</button>`).join('');
  $('room-emotes').querySelectorAll<HTMLButtonElement>('button').forEach((b) => (b.onclick = () => h.emote(Number(b.dataset.e))));
}

export function roomEmote(memberId: number, e: number) {
  const target = $('room-seats').querySelector(`li[data-id="${memberId}"] .name`);
  if (target) {
    const b = document.createElement('span');
    b.className = 'bubble';
    b.textContent = EMOTES[e];
    target.appendChild(b);
    setTimeout(() => b.remove(), 2000);
  }
}

/* ---------- platform waiting screen ---------- */
export function renderWait(msg: Extract<ServerMsg, { t: 'room' }>) {
  $('wait-text').textContent = msg.startsIn
    ? `Waiting for the other players… starting in ${msg.startsIn}s`
    : 'Waiting for the other players…';
  $('wait-seats').innerHTML = msg.players
    .map((p) => `<li><span class="dot" style="background:${PLAYER.colors[p.avatar % PLAYER.colors.length]}"></span><span class="name">${esc(p.name)}</span>${p.online ? '<span class="ok">✔ here</span>' : '<span class="tag">reconnecting…</span>'}</li>`)
    .join('');
}

/* ---------- result screen ---------- */
const OUTCOME: Record<string, [string, string]> = {
  victory: ['VICTORY', 'Every stage held. The beacon stands.'],
  beacon: ['BEACON LOST', 'The beacon fell.'],
  wiped: ['GAME OVER', 'Every tank was destroyed.'],
  abandoned: ['MATCH ENDED', 'Everyone left.'],
};

export function renderResult(msg: Extract<ServerMsg, { t: 'end' }>, yourSeat: number, canRematch: boolean, platform: boolean) {
  const [title, sub] = OUTCOME[msg.outcome] ?? OUTCOME.abandoned;
  $('result-title').textContent = title;
  $('result-sub').textContent = `${sub} Stages cleared: ${msg.stagesCleared} · ${Math.floor(msg.durationSec / 60)}:${String(msg.durationSec % 60).padStart(2, '0')}`;
  $('result-rows').innerHTML = msg.rows.map((r) => `<tr class="r${r.rank}">
      <td class="rank">${r.rank}</td>
      <td><span class="dot" style="background:${r.color}"></span>${esc(r.name)}${r.seat === yourSeat ? ' <span class="dim">(you)</span>' : ''}${r.bot ? ' <span class="dim">bot</span>' : ''}${r.left ? ' <span class="dim">left</span>' : ''}</td>
      <td class="score">${r.score.toLocaleString()}</td>
      <td class="hide-sm dim">${killsTable(r.kills)}</td></tr>`).join('');
  $('btn-rematch').classList.toggle('hidden', !canRematch);
  $('btn-result-back').textContent = platform ? 'Back to lobby' : 'Back to menu';
  $('result-note').textContent = platform
    ? 'The platform shows the coins you earned on its own result card.'
    : 'Kills: basic / fast / power / armor. Best score wins; players who left are ranked last.';
}
