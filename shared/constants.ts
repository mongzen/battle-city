/* =====================================================================
 *  BRICKFRONT ONLINE: every number you tune the game with lives here.
 *  Shared by the server (which runs the match) and the client (which draws it).
 *  No imports of three / DOM / node in this folder.
 *
 *  Units: the field is 208x208 "px" (13x13 tiles of 16px). Speeds are px per second.
 * ===================================================================== */

export const GAME_NAME = 'BRICKFRONT ONLINE';
export const GAME_SLUG = 'brickfront-online';

/* ---------- field ---------- */
export const TILE = 16; // one stage-map character = 16x16 px
export const GRID = 13; // 13x13 tiles
export const CELL = 4; // terrain resolution (a quarter of an 8px half-tile), so bricks break in small pieces
export const FIELD = GRID * TILE; // 208
export const CELLS = FIELD / CELL; // 52 cells per side
export const BULLET_SIZE = 4;

/* ---------- simulation / network ---------- */
export const SIM_HZ = 60; // the server simulates the match 60 times a second
export const STEP = 1 / SIM_HZ;
export const SNAPSHOT_EVERY = 3; // ...and sends a snapshot every 3rd step (20 per second)
export const INTERP_DELAY_MS = 90; // the client draws other things this far in the past, to interpolate smoothly
export const PING_EVERY_MS = 2000;

/* ---------- rooms ---------- */
export const MIN_PLAYERS = 2; // platform games are multiplayer: 2 or more seats (bots count in local play)
export const MAX_PLAYERS = 4;
export const DEFAULT_SEATS = 4;
export const NAME_MAX = 14;
export const LOBBY_WAIT = 20; // quick-play rooms: seconds of countdown once MIN_PLAYERS humans are in, then bots fill the rest
export const LOBBY_MAX_WAIT = 180; // a lobby nobody starts closes after this many seconds
export const PLATFORM_WAIT = 30; // platform rooms: start when the whole roster is in, or after this many seconds with bots for the missing
export const RECONNECT_GRACE = 30; // seconds a dropped player's seat is kept (a bot drives meanwhile)
export const ENDED_KEEP = 120; // seconds a finished room stays open for the result screen and rematch
export const MSG_PER_SEC = 40; // rate limit per socket
export const ROOMS_PER_IP = 3;
export const MAX_PAYLOAD = 4096;

/* ---------- match ---------- */
export const MATCH = {
  stages: 3, // stages per match (a guess at a 5-8 minute match; the host can pick 1-6)
  introTime: 2.5, // "STAGE n" card before play starts
  clearDelay: 2.0, // pause after the last enemy dies
  summaryTime: 5.0, // between-stage score card
  endDelay: 2.5, // pause after the beacon falls / last tank dies, before the result
  clearBonus: 1000, // points to every player still in the fight when a stage is cleared
  friendlyStun: 1.5, // seconds a player is stunned when a teammate shoots them (no damage)
};

/* ---------- players ---------- */
export const PLAYER = {
  lives: 3,
  speed: 46,
  shieldTime: 3, // spawn protection
  spawnTime: 0.9, // spawn sparkle
  respawnDelay: 1.0,
  fireCooldown: 0.12,
  extraLifeEvery: 20000, // points per bonus life (per player)
  // Tank colours a player can pick (the "avatar"). Kept away from the enemy colours below.
  // Two players with the same pick get the next free colour when the match starts.
  colors: ['#38c9a0', '#ff7a3d', '#ff5fa2', '#c6e84a', '#5fd3ff', '#f2efe6'],
  // Spawn tiles [column, row] in seat order, left and right of the beacon.
  spawns: [
    [4, 12],
    [8, 12],
    [2, 12],
    [10, 12],
  ] as [number, number][],
  // Power levels 0..3, gained from star pickups.
  levels: [
    { bulletSpeed: 150, maxBullets: 1, breaksSteel: false }, // 0: start
    { bulletSpeed: 240, maxBullets: 1, breaksSteel: false }, // 1: faster bullet
    { bulletSpeed: 240, maxBullets: 2, breaksSteel: false }, // 2: two bullets at once
    { bulletSpeed: 240, maxBullets: 2, breaksSteel: true }, // 3: breaks steel
  ],
};

/* ---------- enemies ---------- */
export type EnemyKind = 'basic' | 'fast' | 'power' | 'armor';
export const ENEMY_ORDER: EnemyKind[] = ['basic', 'fast', 'power', 'armor'];

export const ENEMY = {
  maxOnScreenBase: 2, // on screen at once = this + 1 per player (2 players: 4, 4 players: 6)
  extraPerPlayer: 0.25, // each player above 2 adds 25% more enemies to every stage's roster
  spawnTime: 0.9,
  firstSpawnDelay: 0.3,
  spawnInterval: 2.6, // seconds between spawns on the first stage
  intervalStepPerStage: 0.15, // each later stage spawns this much faster...
  minSpawnInterval: 1.0, // ...but never faster than this
  spawnColumns: [6, 12, 0], // top-row columns used in rotation
};

export interface EnemyDef {
  speed: number;
  bulletSpeed: number;
  hp: number;
  score: number;
  color: string;
  hpColors?: string[]; // armor: colour at each remaining hit point (index hp-1)
}

export const ENEMY_TYPES: Record<EnemyKind, EnemyDef> = {
  basic: { speed: 30, bulletSpeed: 120, hp: 1, score: 100, color: '#8b97b0' },
  fast: { speed: 58, bulletSpeed: 140, hp: 1, score: 200, color: '#d8b45c' },
  power: { speed: 34, bulletSpeed: 230, hp: 1, score: 300, color: '#b07ad6' },
  armor: { speed: 26, bulletSpeed: 150, hp: 4, score: 400, color: '#4d7fd1', hpColors: ['#9aa3b8', '#d9b45a', '#6fae5a', '#4d7fd1'] },
};

/** The Nth enemy to enter a stage (from 1) flashes; hitting it drops a power-up. */
export const BONUS = { flashingAt: [4, 11, 18, 24], flashColor: '#ff4d5e' };

/* ---------- power-ups ---------- */
export type PowerUpKind = 'star' | 'helmet' | 'clock' | 'shovel' | 'tank' | 'grenade';
export const POWERUP_KINDS: PowerUpKind[] = ['star', 'helmet', 'clock', 'shovel', 'tank', 'grenade'];
export const POWERUPS = {
  lifetime: 18,
  score: 500,
  helmetTime: 10,
  clockTime: 10,
  shovelTime: 18,
  shovelWarn: 3,
  weights: { star: 3, helmet: 2, clock: 2, shovel: 2, tank: 1, grenade: 2 } as Record<PowerUpKind, number>,
};

/* ---------- enemy AI (chances 0..1 used whenever an enemy picks a direction) ---------- */
export const AI = {
  turnMin: 0.8,
  turnMax: 2.6,
  fireMin: 0.5,
  fireMax: 1.6,
  stuckTurn: 0.12,
  downBias: 0.45,
  baseBias: 0.2,
  playerBias: 0.12,
};

export const ICE_SLIDE = 0.2; // seconds a tank keeps sliding on ice

/* ---------- fixed positions (tile coordinates) ---------- */
export const BASE_POS: [number, number] = [6, 12];

/* =====================================================================
 *  STAGES
 *  Each map is 13 strings of 13 characters, one character per tile.
 *    .  empty      B  brick      S  steel
 *    W  water      F  forest     I  ice
 *  Half tiles:
 *    [  brick, left half      ]  brick, right half
 *    ^  brick, top half       _  brick, bottom half
 *    {  steel, left half      }  steel, right half
 *  The beacon, its wall, the four player spawns and the three enemy spawns are
 *  cleared and placed automatically.
 *  enemies: how many of each kind the stage sends with 2 players (more with 3-4).
 * ===================================================================== */
export interface StageDef {
  name: string;
  enemies: Partial<Record<EnemyKind, number>>;
  map: string[];
}

export const STAGES: StageDef[] = [
  {
    name: 'FIRST LIGHT',
    enemies: { basic: 18, fast: 2 },
    map: [
      '.............',
      '.BB..BBB..BB.',
      '.BB..B.B..BB.',
      '.....B.B.....',
      'FF.........FF',
      'FF..SS.SS..FF',
      '..B.......B..',
      '..B..BBB..B..',
      '.....B.B.....',
      '.BBB.....BBB.',
      '.B.........B.',
      '.B.........B.',
      '.............',
    ],
  },
  {
    name: 'RIVER CROSSING',
    enemies: { basic: 14, fast: 4, power: 2 },
    map: [
      '.............',
      '.B.B.BSB.B.B.',
      '.B.B.B.B.B.B.',
      '.............',
      'WWW.WWWWW.WWW',
      'WWW.WWWWW.WWW',
      '....F...F....',
      'SB.BB...BB.BS',
      '...B.....B...',
      '.FF..B_B..FF.',
      '.FF.......FF.',
      '..B.......B..',
      '..B.......B..',
    ],
  },
  {
    name: 'FROSTBITE',
    enemies: { basic: 10, fast: 6, power: 2, armor: 2 },
    map: [
      '.............',
      '.SBBIIIIIBBS.',
      '..BIIIIIIIB..',
      '...IISSSII...',
      '.B.II...II.B.',
      '.B.IIBBBII.B.',
      '...IIIIIII...',
      'BB.IIFFFII.BB',
      '...IIFFFII...',
      '.S.IIIIIII.S.',
      '.BB.......BB.',
      '...B.....B...',
      '...B.....B...',
    ],
  },
  {
    name: 'IRONWORKS',
    enemies: { basic: 8, fast: 4, power: 4, armor: 4 },
    map: [
      '.............',
      '.SS.BBBBB.SS.',
      '.S...B.B...S.',
      '...B.....B...',
      'BB.BSS.SSB.BB',
      '...B.....B...',
      '.F.B.WWW.B.F.',
      '.F.........F.',
      'SS.BBB.BBB.SS',
      '....B...B....',
      '.BB.B.}.B.BB.',
      '.B.........B.',
      '.............',
    ],
  },
  {
    name: 'CANOPY',
    enemies: { basic: 6, fast: 6, power: 4, armor: 4 },
    map: [
      '.............',
      'FFFF.FFF.FFFF',
      'FBBF.F.F.FBBF',
      'FFFF..B..FFFF',
      '..B..SSS..B..',
      'FFF.......FFF',
      'FWW.BB.BB.WWF',
      'FWW.......WWF',
      '...FFFFFFF...',
      '.B.FBB.BBF.B.',
      '.B.FFF.FFF.B.',
      '.............',
      'FF.........FF',
    ],
  },
  {
    name: 'LAST STAND',
    enemies: { basic: 4, fast: 6, power: 4, armor: 6 },
    map: [
      '.............',
      '.B.S.B.B.S.B.',
      '.B.S.B.B.S.B.',
      '.B...B.B...B.',
      '...WW...WW...',
      'SB.WW.F.WW.BS',
      '...BB.F.BB...',
      '.I..IIFII..I.',
      '.IBB.....BBI.',
      '...S.^^^.S...',
      '.B.........B.',
      '.BBS.....SBB.',
      '.............',
    ],
  },
];
