# Game spec: BRICKFRONT ONLINE

Filled in from `GAME-SPEC.template.md` of the NAKALITE game kit. Items marked **(guess)** are my proposals and still need mk or the platform team to confirm.

## 1. Identity

| | |
|---|---|
| Name | BRICKFRONT ONLINE |
| Slug (lowercase, dashes) | `brickfront-online` |
| Game client address (https, the page that runs in the iframe) | **TBD** after deploy, e.g. `https://brickfront-online.onrender.com/` **(guess: Render, Singapore)** |
| Game server address (wss / https) | Same host: `wss://<host>/ws` (one server serves the page and the WebSocket) |
| Team / contact | mk (`mongzen`) |

## 2. Mode

- [x] **placement**: the match ends with a ranking (supported now)
- [ ] **time_only**: not used

## 3. Players

| | |
|---|---|
| Minimum | 2 |
| Maximum | 4 |
| Teams? | No teams in the result. Everyone fights together against computer-driven enemy tanks (co-op), but each player has their own score and the ranking is by score. |

## 4. How a match ends and how players are ranked

- **What ends a match:** the team clears all stages of the match (3 by default), or the beacon is destroyed, or every player is out of tanks.
- **Ranking rule:** highest score wins; players who left the match are ranked below everyone who stayed.
- **Ties:** allowed (equal scores share a rank: 1, 2, 2, 4).
- **A player who leaves mid-match** is ranked last (by score among the leavers) and still appears in the result. A bot keeps driving their tank so the team is not left short. A player whose connection drops has 30 seconds to come back to the same seat; a bot drives meanwhile.
- **A player who never connects:** the match starts when the whole roster is in, or 30 seconds after the first player arrives. A bot takes the missing player's seat; the missing player is listed in the result, ranked last, score 0. If they arrive late they take over their seat and are ranked normally. **(guess: the template suggests "nobody is paid" instead; tell me which you want)**
- **Shortest realistic match:** about 60 seconds (the beacon falls early in stage 1). A full 3-stage match is about 5 to 8 minutes. **(guess)** Suggested "Shortest paid match": 60 s.

## 5. Result numbers

| Field | What the game sends |
|---|---|
| score | Points: enemy kills (basic 100, fast 200, power 300, armor 400), power-ups 500, +1000 to each player still fighting when a stage is cleared |
| ko | Enemy tanks destroyed by that player |
| xp | 0 |
| revives / hunts | 0 |
| playtimeSec | Length of the match |
| map / mode | First stage name / `coop` |

## 6. Rewards (set in the Admin by the platform team)

| | |
|---|---|
| Base coins per player | 10 **(guess, platform default)** |
| Shortest paid match (seconds) | 60 **(guess)** |

## 7. Server

- **Runtime / host:** Node 22 long-running process (`npm start`), WebSocket kept open. Render / Railway / Fly, region Singapore. Not serverless.
- **Undelivered results:** kept in a JSON file (`NAKA_PENDING_FILE`, default `./pending-results.json`) and retried at start-up and every minute. On a host without a persistent disk, point it at a mounted volume.
- **Seat order** = the roster order the platform returns.
- **Env:** `PLATFORM=naka`, `NAKA_API_URL`, `NAKA_SERVER_KEY` (server only, never in the client).

## 8. Done when

- [x] token read from `#token=` and removed from the address bar (`client/src/main.ts` → `takeLaunchToken()`)
- [x] only roster players sit; the table starts by itself when everyone is in
- [x] one result per match, every roster player listed once
- [x] result retried and kept across a restart (`fileResultStore`)
- [x] `ready`, `ended`, `leave` sent to the platform
- [ ] runs inside the platform frame (sound, keyboard, mobile): built for it (sound unlocks on first tap/key, touch pad, `base: './'`), not yet tried in the real frame
- [x] tested locally against a stand-in platform (`npm run fake-platform`); [ ] once on the real host
