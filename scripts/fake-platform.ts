/* =====================================================================
 *  A stand-in for the NAKALITE API, for testing PLATFORM=naka on your own machine.
 *    npm run fake-platform            (listens on http://localhost:4000/api)
 *  Then start the game server with:
 *    PLATFORM=naka NAKA_API_URL=http://localhost:4000/api NAKA_SERVER_KEY=dev npm run dev
 *  and open one tab per player (it prints the links):
 *    http://localhost:5173/?session=S1#token=launch-u1
 *  The roster is u1..u4 (set ROSTER=2 for two players). Results are printed here.
 * ===================================================================== */
import http from 'node:http';

const PORT = Number(process.env.FAKE_PORT ?? 4000);
const N = Math.max(2, Math.min(4, Number(process.env.ROSTER ?? 2)));
const roster = Array.from({ length: N }, (_, i) => ({ userId: `u${i + 1}`, username: `Player${i + 1}` }));
const session = {
  sessionId: 'S1', status: 'launching', partyId: 'P1', roster,
  game: { slug: 'brickfront-online', title: 'BRICKFRONT ONLINE', players: { min: 2, max: 4 } },
  reward: { mode: 'placement', baseCoins: 10, minDurationSec: 60 },
};

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const send = (status: number, json: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
    if (req.headers.authorization !== 'Bearer dev') return send(401, { message: 'bad server key' });
    if (req.url === '/api/internal/game-sessions/identify') {
      const token = JSON.parse(body || '{}').token as string;
      const player = roster.find((r) => `launch-${r.userId}` === token);
      return player ? send(200, { data: { player, session } }) : send(401, { message: 'invalid token' });
    }
    if (req.url === '/api/internal/game-sessions/S1/result') {
      console.log('[fake-platform] RESULT', body);
      return send(200, { data: { replayed: false, payouts: [] } });
    }
    if (req.url === '/api/internal/game-sessions/S1') return send(200, { data: session });
    send(404, { message: 'not found' });
  });
}).listen(PORT, () => {
  console.log(`fake platform on http://localhost:${PORT}/api (server key "dev")`);
  for (const r of roster) console.log(`  ${r.username}: http://localhost:5173/?session=S1#token=launch-${r.userId}`);
});
