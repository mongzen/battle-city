/* =====================================================================
 *  npm run bots -- <CODE|quick> <n> [url]
 *  Sends n test players into one room over a real WebSocket. They press Ready,
 *  drive around at random and fire, and print the result when the match ends.
 *  Use it to test the full flow and load:  npm run bots -- quick 4
 * ===================================================================== */
import WebSocket from 'ws';
import type { ServerMsg } from '../shared/protocol.ts';

const [codeArg = 'quick', nArg = '2', url = 'ws://localhost:2567/ws'] = process.argv.slice(2);
const n = Math.max(1, Math.min(8, Number(nArg) || 2));

function runBot(i: number, code: string | null): Promise<string> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    let roomCode = '';
    let timer: NodeJS.Timeout | undefined;
    ws.on('open', () => {
      ws.send(JSON.stringify(code ? { t: 'join', mode: 'code', code, name: `Tester${i}`, avatar: i } : { t: 'join', mode: 'quick', name: `Tester${i}`, avatar: i }));
    });
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as ServerMsg;
      if (msg.t === 'welcome') { roomCode = msg.code; ws.send(JSON.stringify({ t: 'ready', v: true })); resolve(roomCode); }
      if (msg.t === 'error') console.log(`[bot ${i}] error: ${msg.msg}`);
      if (msg.t === 'start') {
        console.log(`[bot ${i}] match started in seat ${msg.you}`);
        timer = setInterval(() => ws.send(JSON.stringify({ t: 'in', d: Math.floor(Math.random() * 5) - 1, f: Math.random() < 0.5 ? 1 : 0 })), 300);
      }
      if (msg.t === 'end') {
        clearInterval(timer);
        console.log(`[bot ${i}] ${msg.outcome}: ${msg.rows.map((r) => `#${r.rank} ${r.name} ${r.score}`).join(', ')}`);
        ws.close();
      }
    });
    ws.on('close', () => { clearInterval(timer); resolve(roomCode); });
  });
}

const first = await runBot(0, codeArg === 'quick' ? null : codeArg);
console.log(`room ${first}`);
for (let i = 1; i < n; i++) await runBot(i, codeArg === 'quick' ? null : first);
