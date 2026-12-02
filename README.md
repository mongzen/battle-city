# Brickfront

An original tank battle game in one file. Open `index.html` in any modern browser. There is nothing to install or build.

Vanilla JavaScript, Canvas 2D and the Web Audio API. Every sprite is drawn in code and every sound is synthesized, so there are no image or audio files.

## Controls

| Key | Action |
|---|---|
| Arrow keys / WASD | Move |
| Space / J | Fire (hold to keep firing) |
| P / Esc | Pause |
| Enter | Start / restart |
| M | Mute |
| Left / Right on the title screen | Choose the starting stage |

## How the code is laid out

All the settings sit at the top of `index.html` in the `CONFIG` object. Below it come the classes:

| Class | Job |
|---|---|
| `Input` | Keyboard state. The last direction held wins. |
| `GameAudio` | Synthesized sounds. To add one, add an entry to its `sounds` table. |
| `GameMap` | The terrain on a 52x52 grid of 4px cells, so bricks break in quarter-tile pieces. Also handles tank/terrain and bullet/terrain collisions. |
| `Bullet` | Moves in 2px sub-steps so fast bullets never skip a wall. |
| `Tank`, `PlayerTank`, `EnemyTank` | Grid-aligned movement that snaps to 8px when turning, plus firing, shields and AI. |
| `UI` | The 5x7 bitmap font, the side panel and the title, intro, pause, clear and game over screens. |
| `Game` | The state machine, the fixed 60 FPS loop, bullet collisions and rendering. |

The map and audio classes are called `GameMap` and `GameAudio` so they don't hide the browser's built-in `Map` and `Audio`.

## Tuning difficulty

Everything below lives in `CONFIG`:

- **Enemy pressure:** `ENEMY.maxOnScreen` sets how many enemies can be on the field at once. `ENEMY.spawnInterval` and `ENEMY.intervalStepPerStage` set how quickly they arrive, and `ENEMY.minSpawnInterval` is the fastest they can ever arrive.
- **Enemy strength:** in `ENEMY_TYPES.<kind>`, `speed` and `bulletSpeed` are in pixels per second, `hp` is the number of hits to kill, and `score` is the points awarded.
- **Enemy behaviour:** lower `AI.fireMin` and `AI.fireMax` to make enemies shoot more often. Raise `AI.baseBias` to send them at the beacon more, or `AI.playerBias` to make them hunt you. `AI.downBias` is how strongly they drift down the screen.
- **Player:** `PLAYER.lives`, `PLAYER.speed` and `PLAYER.shieldTime`. `PLAYER.levels` sets bullet speed, bullets at once and steel-breaking for each star level.
- **Other:** `ICE_SLIDE` is how far tanks slide on ice. `EXTRA_LIFE_EVERY` is the score needed for each bonus life.

## Adding a stage

1. Copy one of the entries in `CONFIG.STAGES` and give it a new `name`.
2. Edit the `map`. It is 13 strings of 13 characters, and each character is one 16x16 tile:
   `.` empty, `B` brick, `S` steel, `W` water, `F` forest, `I` ice,
   `[` `]` `^` `_` left, right, top and bottom half brick, `{` `}` left and right half steel.
3. Set `enemies`, for example `{ basic: 20 }`.

The game places the beacon, its brick wall, the player spawn (column 4, bottom row) and the three enemy spawns (columns 0, 6 and 12, top row) for you. Anything you write on those tiles is replaced. A map with the wrong size or an unknown character still loads, with a warning in the browser console.

After the last stage the game loops back to stage 1, and each new round spawns enemies a little faster.
