/* =====================================================================
 *  WebSocket client: connect, automatic reconnect (0.5s -> 1 -> 2 -> 4),
 *  resume into the same seat with the token from `welcome`, and ping every 2s.
 * ===================================================================== */
import { PING_EVERY_MS } from '../../shared/constants.ts';
import type { ClientMsg, ServerMsg } from '../../shared/protocol.ts';

const RESUME_KEY = 'brickfront.resume';

export type NetStatus = 'connecting' | 'open' | 'reconnecting' | 'closed';

export class Net {
  private ws: WebSocket | null = null;
  private backoff = 500;
  private pingTimer = 0;
  private wantOpen = false;
  private onOpenOnce: (() => void) | null = null;
  ping = 0; // ms, round trip
  status: NetStatus = 'closed';
  onMessage: (msg: ServerMsg) => void = () => {};
  onStatus: (s: NetStatus) => void = () => {};

  constructor(private url: string) {}

  /** Opens the socket; `first` is sent once it is open (join or resume). */
  connect(first: () => void) {
    this.wantOpen = true;
    this.onOpenOnce = first;
    this.open();
  }

  private open() {
    this.setStatus(this.status === 'open' || this.status === 'reconnecting' ? 'reconnecting' : 'connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.backoff = 500;
      this.setStatus('open');
      const saved = this.savedResume();
      if (this.onOpenOnce) { const f = this.onOpenOnce; this.onOpenOnce = null; f(); }
      else if (saved) this.send({ t: 'resume', code: saved.code, token: saved.token });
      clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => this.send({ t: 'ping', c: performance.now() }), PING_EVERY_MS);
    };
    ws.onmessage = (e) => {
      let msg: ServerMsg;
      try { msg = JSON.parse(String(e.data)); } catch { return; }
      if (msg.t === 'pong') { this.ping = Math.round(performance.now() - msg.c); return; }
      if (msg.t === 'welcome') this.saveResume(msg.code, msg.token);
      if (msg.t === 'kicked' || (msg.t === 'error' && msg.fatal)) this.forget();
      if (msg.t === 'error' && msg.msg === 'resume-failed') { this.forget(); this.wantOpen = false; }
      this.onMessage(msg);
    };
    ws.onclose = () => {
      clearInterval(this.pingTimer);
      if (this.ws !== ws) return;
      this.ws = null;
      if (!this.wantOpen || !this.savedResume()) { this.setStatus('closed'); return; }
      this.setStatus('reconnecting');
      setTimeout(() => this.wantOpen && this.open(), this.backoff);
      this.backoff = Math.min(4000, this.backoff * 2);
    };
  }

  send(msg: ClientMsg) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /** Leave on purpose: no reconnect. */
  close() {
    this.wantOpen = false;
    this.forget();
    this.ws?.close();
    this.ws = null;
    this.setStatus('closed');
  }

  private setStatus(s: NetStatus) {
    if (s === this.status) return;
    this.status = s;
    this.onStatus(s);
  }

  savedResume(): { code: string; token: string } | null {
    try { const v = JSON.parse(sessionStorage.getItem(RESUME_KEY) ?? 'null'); return v && v.code && v.token ? v : null; } catch { return null; }
  }
  private saveResume(code: string, token: string) {
    try { sessionStorage.setItem(RESUME_KEY, JSON.stringify({ code, token })); } catch { /* storage blocked */ }
  }
  forget() {
    try { sessionStorage.removeItem(RESUME_KEY); } catch { /* storage blocked */ }
  }
}

/** Where the game server is: VITE_WS_URL if set, else /ws on the same host (Vite proxies it in dev). */
export function serverUrl(): string {
  const env = (import.meta as unknown as { env?: Record<string, string> }).env;
  if (env?.VITE_WS_URL) return env.VITE_WS_URL;
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}
