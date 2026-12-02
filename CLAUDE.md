# BRICKFRONT ONLINE: notes for Claude

Read `docs/GAME-STARTER.md` (the team's rules for every multiplayer game) and `docs/GAME-SPEC.md` (this game's spec) first.
Game logic lives in `shared/` and is tested with `npm test`; the server decides, the client only sends input and draws.
Before finishing a change: `npm run typecheck`, `npm test`, and play it in two tabs with `npm run dev`.
