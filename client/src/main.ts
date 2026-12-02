/* =====================================================================
 *  Boot: loading -> menu (or platform waiting room) -> lobby -> game -> result.
 *  Wires the network, the screens, the input and the 3D world together.
 * ===================================================================== */
import { STAGES } from '../../shared/constants.ts';
import { Terrain } from '../../shared/rules.ts';
import { EMOTES, type RoomOpts, type ServerMsg } from '../../shared/protocol.ts';
import { audio } from './audio.ts';
import { GameView } from './game.ts';
import { Input } from './input.ts';
import { cleanTypedName, loadProfile, renderOpts, renderResult, renderRoom, renderSwatches, renderWait, roomEmote, saveProfile, show, toast } from './lobby.ts';
import { embedded, takeLaunchToken, toPlatform } from './naka-platform.client.ts';
import { Net, serverUrl } from './net.ts';
import { World } from './render/scene.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/* ---------- world (always rendering, the menu sits on top of a live field) ---------- */
const world = new World($<HTMLCanvasElement>('view'));
world.setTerrain(new Terrain(STAGES[0]).cells);
const game = new GameView(world);
window.addEventListener('resize', () => world.resize());

let lastFrame = performance.now();
function frame(now: number) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  game.frame(dt);
  world.render(dt);
  if (game.active) $('hud-ping').textContent = `${net.ping} ms`;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

/* ---------- state ---------- */
const net = new Net(serverUrl());
const input = new Input();
const profile = loadProfile();
let you = -1; // member id
let platform = false;
let roomState: ServerMsg | null = null;
let lastEnd: Extract<ServerMsg, { t: 'end' }> | null = null;
let readySent = false;
const isTouch = matchMedia('(pointer: coarse)').matches;

function platformReady() {
  if (readySent) return;
  readySent = true;
  toPlatform({ type: 'ready' });
}

/* ---------- input ---------- */
input.onAnyKey = () => audio.unlock();
input.onChange = (d, f) => net.send({ t: 'in', d, f: f ? 1 : 0 });
input.onKey = (code) => { if (code === 'KeyM') toggleMute(); };
input.bindTouch($('pad'), $('fire'));
document.addEventListener('pointerdown', () => audio.unlock(), { capture: true });

function toggleMute() {
  const m = audio.toggleMute();
  $('btn-mute').textContent = m ? '🔇' : '🔊';
}
$('btn-mute').onclick = toggleMute;

function setPlaying(on: boolean) {
  input.enabled = on;
  if (!on) input.reset();
  $('touch').classList.toggle('hidden', !(on && isTouch));
}

/* ---------- network ---------- */
net.onStatus = (s) => {
  $('netbar').classList.toggle('hidden', s !== 'reconnecting');
  if (s === 'open') input.resend();
  if (s === 'closed' && !platform && !launchToken) {
    if (you !== -1) { leaveToMenu(); toast('Lost the connection.'); }
    else if (!$('screen-wait').classList.contains('hidden')) { openMenu(); toast('Could not reach the game server.'); }
  }
};

net.onMessage = (msg) => {
  switch (msg.t) {
    case 'welcome':
      you = msg.you;
      platform = msg.platform;
      audio.play('join');
      break;
    case 'room':
      roomState = msg;
      if (msg.state === 'lobby') {
        game.stop();
        setPlaying(false);
        if (msg.platform) { renderWait(msg); show('wait'); platformReady(); }
        else { renderRoom(msg, you, roomHandlers); show('room'); }
      }
      break;
    case 'start':
      game.start(msg);
      show('none');
      setPlaying(msg.you >= 0);
      break;
    case 'terrain':
      game.terrain(msg);
      break;
    case 'snap':
      game.snapshot(msg);
      break;
    case 'end':
      lastEnd = msg;
      setPlaying(false);
      game.stop();
      showResult();
      toPlatform({ type: 'ended', won: msg.outcome === 'victory' });
      break;
    case 'chat':
      if (game.active) game.emote(msg.id, msg.e);
      else roomEmote(msg.id, msg.e);
      break;
    case 'kicked':
      toast('The host removed you from the room.');
      leaveToMenu();
      break;
    case 'error':
      if (msg.msg === 'resume-failed') { if (!platform) leaveToMenu(); else waitMessage('This match is no longer available.', true); return; }
      toast(msg.msg);
      if (msg.fatal) {
        if (platform || launchToken) waitMessage(msg.msg, true);
        else leaveToMenu();
      }
      break;
  }
};

function showResult() {
  if (!lastEnd) return;
  const mySeat = game.seats.find((s) => s.id === you)?.seat ?? -1;
  const r = roomState && roomState.t === 'room' ? roomState : null;
  const canRematch = !platform && !!r && (r.host === you || r.opts.pub);
  renderResult(lastEnd, mySeat, canRematch, platform);
  show('result');
}

function waitMessage(text: string, showBack: boolean) {
  $('wait-text').textContent = text;
  $('wait-seats').innerHTML = '';
  $('btn-wait-back').classList.toggle('hidden', !showBack);
  show('wait');
  platformReady();
}

function leaveToMenu() {
  net.close();
  you = -1;
  roomState = null;
  game.stop();
  setPlaying(false);
  if (platform || launchToken) { toPlatform({ type: 'leave' }); waitMessage('You left the match.', false); return; }
  openMenu();
}

/* ---------- menu ---------- */
let avatar = profile.avatar;
function openMenu() {
  ($('in-name') as HTMLInputElement).value = profile.name;
  renderSwatches($('swatches'), avatar, (i) => { avatar = i; saveProfile({ name: currentName(), avatar }); openMenu(); });
  show('menu');
  platformReady();
}
const currentName = () => cleanTypedName(($('in-name') as HTMLInputElement).value);
$('in-name').addEventListener('change', () => { profile.name = currentName(); saveProfile({ name: profile.name, avatar }); });

function join(mode: 'quick' | 'create' | 'code', extra: { code?: string; opts?: RoomOpts } = {}) {
  audio.unlock();
  profile.name = currentName();
  saveProfile({ name: profile.name, avatar });
  waitMessage('Connecting…', false);
  net.connect(() => net.send({ t: 'join', mode, name: profile.name, avatar, ...extra }));
}

$('btn-quick').onclick = () => join('quick');
$('btn-join').onclick = () => {
  const code = ($('in-code') as HTMLInputElement).value.toUpperCase().replace(/[^A-Z]/g, '');
  if (code.length !== 4) return toast('A room code is 4 letters.');
  join('code', { code });
};
$('in-code').addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') $('btn-join').click(); });

let createOpts: RoomOpts = { pub: false, seats: 4, stages: 3, first: -1 };
$('btn-create').onclick = () => {
  profile.name = currentName();
  saveProfile({ name: profile.name, avatar });
  renderOpts($('create-opts'), createOpts, true, (o) => (createOpts = o));
  show('create');
};
$('btn-create-back').onclick = openMenu;
$('btn-create-go').onclick = () => join('create', { opts: createOpts });

/* ---------- room ---------- */
const roomHandlers = {
  ready: (v: boolean) => net.send({ t: 'ready', v }),
  start: () => net.send({ t: 'host', a: 'start' }),
  addBot: () => net.send({ t: 'host', a: 'addBot' }),
  kick: (id: number) => net.send({ t: 'host', a: 'kick', id }),
  opts: (opts: RoomOpts) => net.send({ t: 'host', a: 'opts', opts }),
  avatar: (i: number) => { avatar = i; saveProfile({ name: profile.name, avatar }); net.send({ t: 'avatar', v: i }); },
  emote: (e: number) => net.send({ t: 'chat', e }),
};
$('btn-leave').onclick = () => { net.send({ t: 'leave' }); leaveToMenu(); };
const inviteLink = (code: string) => `${location.origin}${location.pathname}?room=${code}`;
async function copy(text: string, what: string) {
  try { await navigator.clipboard.writeText(text); toast(`${what} copied.`); } catch { toast(text); }
}
$('btn-copy-code').onclick = () => roomState?.t === 'room' && copy(roomState.code, 'Room code');
$('btn-copy-link').onclick = () => roomState?.t === 'room' && copy(inviteLink(roomState.code), 'Invite link');

/* ---------- in game ---------- */
$('btn-emote').onclick = () => $('emote-bar').classList.toggle('hidden');
$('emote-bar').innerHTML = EMOTES.map((e, i) => `<button data-e="${i}">${e}</button>`).join('');
$('emote-bar').querySelectorAll<HTMLButtonElement>('button').forEach((b) => (b.onclick = () => { net.send({ t: 'chat', e: Number(b.dataset.e) }); $('emote-bar').classList.add('hidden'); }));
let quitArmed = 0;
$('btn-quit').onclick = () => {
  if (performance.now() - quitArmed < 2500) { net.send({ t: 'leave' }); leaveToMenu(); return; }
  quitArmed = performance.now();
  toast('Press ✕ again to leave. Leaving ranks you last.');
};

/* ---------- result ---------- */
$('btn-rematch').onclick = () => net.send({ t: 'rematch' });
$('btn-result-back').onclick = () => {
  if (platform) { toPlatform({ type: 'leave' }); return; }
  net.send({ t: 'leave' });
  leaveToMenu();
};
$('btn-wait-back').onclick = () => {
  if (platform || launchToken) toPlatform({ type: 'leave' });
  else openMenu();
};

/* ---------- start ---------- */
const launchToken = takeLaunchToken();
const inviteCode = new URLSearchParams(location.search).get('room')?.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) ?? '';
if (launchToken) {
  // Launched by the platform: no menu, the platform decides who sits where.
  platform = true;
  waitMessage('Joining the match…', false);
  net.connect(() => net.send({ t: 'join', mode: 'platform', name: '', avatar: 0, token: launchToken }));
} else if (net.savedResume()) {
  // A reload or a dropped tab: go straight back into the same seat.
  waitMessage('Reconnecting…', false);
  net.connect(() => { const s = net.savedResume(); if (s) net.send({ t: 'resume', code: s.code, token: s.token }); });
} else if (embedded && !inviteCode) {
  waitMessage('Open this game from the platform to play.', false);
} else {
  openMenu();
  if (inviteCode.length === 4) {
    ($('in-code') as HTMLInputElement).value = inviteCode;
    $('invite-note').textContent = `You're invited to room ${inviteCode}.`;
    $('invite-note').classList.remove('hidden');
    if (profile.name) join('code', { code: inviteCode });
  }
}
