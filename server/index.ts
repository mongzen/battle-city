/* =====================================================================
 *  The game server: one process serves the built page (dist/) and the WebSocket at /ws,
 *  and runs every room's match at a fixed 60 steps a second.
 *
 *    npm run dev     server (watch) on 2567 + Vite on 5173 (Vite proxies /ws here)
 *    npm start       production: serves dist/ and /ws on $PORT
 * ===================================================================== */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { MAX_PAYLOAD, MSG_PER_SEC, STEP, STAGES } from '../shared/constants.ts';
import { validateStage } from '../shared/rules.ts';
import type { ClientMsg } from '../shared/protocol.ts';
import { RoomManager, type Conn } from './rooms.ts';
import { LocalAdapter } from './platform/local.ts';
import { NakaAdapter } from './platform/naka.ts';
import type { PlatformAdapter } from './platform/adapter.ts';

/* ---------- settings ---------- */
const args = process.argv.slice(2);
const argValue = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
loadDotEnv();
const PORT = Number(argValue('--port') ?? process.env.PORT ?? 2567);
const DEV = args.includes('--dev');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

for (const s of STAGES) for (const e of validateStage(s)) console.warn(`[stage] ${e}`);

const adapter: PlatformAdapter = process.env.PLATFORM === 'naka' ? new NakaAdapter(process.env) : new LocalAdapter();
const rooms = new RoomManager(adapter);
if (adapter.flush) {
  const flush = () => void adapter.flush!().catch((e) => console.error('[naka] flush failed', e));
  flush();
  setInterval(flush, 60_000);
}

/* ---------- static files ---------- */
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, rooms: rooms.rooms.size, platform: adapter.kind }));
    }
    if (DEV) {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('Dev server: open the Vite page (http://localhost:5173).');
    }
    // normalize + stay inside dist/ (no path traversal)
    const rel = path.normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    let file = path.join(DIST, rel || 'index.html');
    if (!file.startsWith(DIST)) { res.writeHead(400); return res.end('Bad request'); }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end('Run "npm run build" first.'); }
    const ext = path.extname(file);
    res.writeHead(200, {
      'content-type': TYPES[ext] ?? 'application/octet-stream',
      'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    });
    fs.createReadStream(file).pipe(res);
  } catch {
    res.writeHead(400);
    res.end('Bad request');
  }
});

/* ---------- WebSocket ---------- */
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_PAYLOAD });

wss.on('connection', (ws, req) => {
  const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim();
  const c: Conn = { ws, ip, room: null, member: null, busy: false };
  let windowStart = Date.now(), count = 0;

  ws.on('message', (data) => {
    // rate limit
    const now = Date.now();
    if (now - windowStart >= 1000) { windowStart = now; count = 0; }
    if (++count > MSG_PER_SEC) return ws.close(4008, 'Too many messages');

    let msg: ClientMsg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof (msg as { t?: unknown }).t !== 'string') return;

    if (msg.t === 'ping') {
      if (typeof msg.c === 'number') ws.send(JSON.stringify({ t: 'pong', c: msg.c }));
      return;
    }
    if (!c.room) {
      if (msg.t === 'join') void rooms.join(c, msg).catch((e) => console.error('[join]', e));
      else if (msg.t === 'resume') rooms.resume(c, msg);
      return;
    }
    if (c.room.closed || !c.member) return rooms.detach(c);
    if (msg.t === 'leave') {
      c.room.handle(c.member, msg);
      return rooms.detach(c);
    }
    c.room.handle(c.member, msg);
  });

  ws.on('close', () => rooms.disconnect(c));
  ws.on('error', () => ws.close());
});

/* ---------- the loop: fixed 60 Hz steps with catch-up (setInterval drifts, especially on Windows) ---------- */
let last = performance.now(), acc = 0;
setInterval(() => {
  const now = performance.now();
  acc += (now - last) / 1000;
  last = now;
  let steps = 0;
  while (acc >= STEP && steps < 8) {
    rooms.step();
    acc -= STEP;
    steps++;
  }
  if (steps === 8) acc = 0; // too far behind: drop the backlog instead of spiralling
}, 4);
setInterval(() => rooms.heartbeat(), 1000);

server.listen(PORT, () => {
  console.log(`BRICKFRONT ONLINE server on http://localhost:${PORT} (${DEV ? 'dev' : 'serving dist/'}, platform: ${adapter.kind})`);
});

/** Reads .env (and .env.local) into process.env without overriding real environment variables. */
function loadDotEnv() {
  for (const name of ['.env.local', '.env']) {
    try {
      for (const line of fs.readFileSync(name, 'utf8').split(/\r?\n/)) {
        const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
        if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
      }
    } catch {
      /* no file */
    }
  }
}
