/* LocalAdapter: an ordinary web game. Names are typed by the player; results are only logged. */
import crypto from 'node:crypto';
import { NAME_MAX } from '../../shared/constants.ts';
import { cleanName, isInt } from '../../shared/protocol.ts';
import type { JoinMsg, PlatformAdapter } from './adapter.ts';

export class LocalAdapter implements PlatformAdapter {
  readonly kind = 'local' as const;

  async identify(join: JoinMsg) {
    const name = cleanName(join.name, NAME_MAX) || `Guest${crypto.randomInt(1000, 10000)}`;
    return { playerId: `local-${crypto.randomBytes(6).toString('hex')}`, name, avatar: isInt(join.avatar, 0, 99) ? join.avatar : 0 };
  }

  async canPlay() {
    return true;
  }

  async saveResult(record: Parameters<PlatformAdapter['saveResult']>[0]) {
    const line = record.ranking.map((r) => `#${r.rank} ${r.playerId} ${r.score}`).join(', ');
    console.log(`[result] room ${record.roomCode} (${record.stage}, ${Math.round((record.endedAt - record.startedAt) / 1000)}s): ${line}`);
    return { ok: true, retry: false };
  }
}
