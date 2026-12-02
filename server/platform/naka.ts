/* =====================================================================
 *  NakaAdapter: the game was launched from NAKALITE.
 *  - The client sends the launch token (from #token=...) in its join message.
 *  - identify() asks the platform who holds it, and which session (room) and roster it belongs to.
 *  - saveResult() reports every roster player once, retried and kept in a file across restarts.
 *  The server key stays here, on the server. Never log it, never send it to a client.
 * ===================================================================== */
import fs from 'node:fs';
import { createNakaPlatform, fileResultStore, NakaPlatformError } from './naka-platform.ts';
import type { JoinMsg, MatchRecord, PlatformAdapter } from './adapter.ts';


export class NakaAdapter implements PlatformAdapter {
  readonly kind = 'naka' as const;
  private naka: ReturnType<typeof createNakaPlatform>;
  /** session id -> who may sit in it (from identify) */
  private sessions = new Map<string, { roster: Set<string> }>();

  constructor(env: NodeJS.ProcessEnv) {
    const apiUrl = env.NAKA_API_URL, serverKey = env.NAKA_SERVER_KEY;
    if (!apiUrl || !serverKey) throw new Error('PLATFORM=naka needs NAKA_API_URL and NAKA_SERVER_KEY (see .env.example)');
    this.naka = createNakaPlatform({
      apiUrl,
      serverKey,
      store: fileResultStore(env.NAKA_PENDING_FILE || './pending-results.json', fs),
    });
  }

  async identify(join: JoinMsg) {
    if (typeof join.token !== 'string' || join.token.length < 8 || join.token.length > 2048) {
      return { error: 'Open this game from the platform to play.' };
    }
    try {
      const { player, session } = await this.naka.identify(join.token);
      this.sessions.set(session.sessionId, { roster: new Set(session.roster.map((r) => r.userId)) });
      return {
        playerId: player.userId,
        name: player.username,
        roomHint: session.sessionId,
        roster: session.roster.map((r) => ({ playerId: r.userId, name: r.username })),
      };
    } catch (e) {
      return { error: e instanceof NakaPlatformError ? e.message : 'Could not reach the platform.' };
    }
  }

  async canPlay(playerId: string, roomCode: string) {
    return this.sessions.get(roomCode)?.roster.has(playerId) ?? false;
  }

  async saveResult(record: MatchRecord) {
    try {
      const out = await this.naka.reportResult({
        sessionId: record.roomCode,
        startedAt: record.startedAt,
        endedAt: record.endedAt,
        mode: 'coop',
        map: record.stage,
        players: record.ranking.map((r) => ({ userId: r.playerId, rank: r.rank, score: r.score, ko: r.ko, playtimeSec: r.playtimeSec })),
      });
      console.log(`[naka] result of ${record.roomCode}: ${out.delivered ? 'delivered' : 'queued for retry'}`);
      return { ok: true, retry: false };
    } catch (e) {
      console.error(`[naka] result of ${record.roomCode} refused: ${(e as Error).message}`);
      return { ok: false, retry: false };
    }
  }

  async flush() {
    const n = await this.naka.flushPending();
    if (n) console.log(`[naka] delivered ${n} kept result(s)`);
  }

}
