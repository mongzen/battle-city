# BRICKFRONT ONLINE

เกมรถถังเล่นร่วมกัน 2–4 คนบน browser (PC + มือถือ) ช่วยกันป้องกัน "beacon" จากรถถังศัตรูที่บุกมาจากด้านบน ทุกคนสู้ทีมเดียวกัน แต่จัดอันดับตอนจบตามคะแนนของแต่ละคน

สร้างตาม NAKALITE game kit (`docs/GAME-STARTER.md`): Three.js + Vite + TypeScript ฝั่ง client, Node + `ws` แบบ server-authoritative, ห้อง/lobby/quick play/โค้ดห้อง/reconnect/บอท และเชื่อมแพลตฟอร์มผ่าน `PlatformAdapter`
เนื้อหาเกม (ด่าน 6 ด่าน, ศัตรู 4 แบบ, power-up 6 แบบ) มาจาก BRICKFRONT เวอร์ชันไฟล์เดียว ซึ่งยังอยู่ที่ `classic/index.html` (เปิดใน browser ได้ตรงๆ เล่นคนเดียว)

## เริ่มใช้งาน

ต้องมี Node 22 ขึ้นไป

```bash
npm install
npm run dev        # server :2567 + Vite :5173  → เปิด http://localhost:5173
```

เปิด 2 แท็บ: แท็บแรกกด **Create Room** แล้วส่งโค้ด 4 ตัว (หรือ invite link) ให้แท็บที่สอง กด **Join with Code** หรือกด **Quick Play** ทั้งสองแท็บ
มือถือใน Wi-Fi เดียวกันเปิด `http://<ip-เครื่อง>:5173` ได้เลย

| คำสั่ง | ทำอะไร |
|---|---|
| `npm run dev` | dev server + client (hot reload) |
| `npm run build` | build หน้าเว็บไปที่ `dist/` |
| `npm start` | production: server ตัวเดียวเสิร์ฟ `dist/` และ WebSocket `/ws` บน `$PORT` |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | test ของ rules engine + test ของ kit |
| `npm run bots -- quick 3` | ส่งผู้เล่นทดสอบ 3 ตัวเข้าห้องผ่าน WebSocket จริง (หรือใส่โค้ดห้องแทน `quick`) |
| `npm run fake-platform` | แพลตฟอร์มจำลองสำหรับทดสอบโหมด NAKALITE บนเครื่อง |

## วิธีเล่น

- เดิน: ลูกศร / WASD · ยิง: Space / J · ปิดเสียง: M · มือถือ: ปุ่มทิศทางซ้าย, ปุ่ม FIRE ขวา
- แต่ละคนมี 3 ชีวิต และโล่ 3 วินาทีตอนเกิด · ยิงโดนเพื่อนจะทำให้เพื่อนชะงัก 1.5 วินาที ไม่ตาย
- แมตช์ = 3 ด่าน (host เลือก 1–6 ได้) · จบเมื่อผ่านครบ, beacon ถูกทำลาย หรือทุกคนหมดชีวิต
- คะแนน: Basic 100, Fast 200, Power 300, Armor 400, เก็บ power-up 500, ผ่านด่าน +1000 ทุกคนที่ยังสู้อยู่
- รถถังกะพริบแดงจะดรอป power-up: Star (กระสุนแรงขึ้น 3 ระดับ, ระดับ 3 ทะลุเหล็ก), Helmet (โล่), Clock (แช่แข็งศัตรู), Shovel (กำแพง beacon เป็นเหล็ก), Tank (+1 ชีวิต), Grenade (ระเบิดศัตรูทั้งจอ)
- ผู้เล่น 3–4 คน: ศัตรูต่อด่านเพิ่ม 25% ต่อคน และขึ้นจอพร้อมกันได้มากขึ้น

## ระบบห้อง

- **Quick Play** หาห้อง public ที่ยังรออยู่ (เลือกห้องที่คนเยอะสุด) ไม่มีก็สร้างใหม่ · เริ่มเองเมื่อเต็ม หรือ 20 วิหลังมีคนครบ 2 แล้วเติมบอท
- **Create Room** host ตั้งค่าที่นั่ง 2–4, จำนวนด่าน, ด่านแรก, public/private · กด Start ได้เมื่อทุกคน ready · Kick / Add Bot ได้ · host ออก → โอนให้คนที่อยู่นานสุด
- **Join with Code** โค้ด 4 ตัว (ไม่มี I/O) · ลิงก์เชิญ `?room=ABCD`
- หลุดกลางเกม: ที่นั่งเก็บไว้ 30 วิ บอทขับแทนระหว่างนั้น · เปิดแท็บใหม่/รีโหลดจะกลับเข้าที่เดิมอัตโนมัติ · เกิน 30 วิ บอทขับต่อจนจบ แต่คนนั้นถูกจัดอันดับท้าย
- จบเกม: หน้าผลอันดับ + **Play again** (host) กลับไปห้องรอเดิม

## เชื่อมแพลตฟอร์ม NAKALITE

ตั้ง `.env` (ดู `.env.example`):

```
PLATFORM=naka
NAKA_API_URL=https://<platform>/api
NAKA_SERVER_KEY=<key จาก Admin>   # อยู่บน server เท่านั้น
```

- client อ่าน `#token=` แล้วลบออกจาก address bar ทันที ส่งให้ server ผ่าน WebSocket
- server ถาม platform ว่า token เป็นของใคร อยู่ session ไหน roster มีใครบ้าง · ห้อง = session · นั่งตามลำดับ roster
- เริ่มเองเมื่อ roster ครบ หรือ 30 วิหลังคนแรกเข้า (บอทนั่งแทนคนที่ไม่มา) · 1 ห้อง = 1 แมตช์
- จบแมตช์ส่งผล 1 ครั้ง ทุกคนใน roster ครั้งเดียว · ส่งไม่ได้จะเก็บใน `pending-results.json` แล้วลองใหม่ทุกนาที
- ส่ง `ready` / `ended` / `leave` ให้หน้า platform ผ่าน `postMessage`

ทดสอบบนเครื่อง: `npm run fake-platform` แล้วรัน server ด้วย `PLATFORM=naka NAKA_API_URL=http://localhost:4000/api NAKA_SERVER_KEY=dev npm run dev` แล้วเปิดลิงก์ที่ fake-platform พิมพ์ออกมา (หนึ่งแท็บต่อผู้เล่น)

รายละเอียดสำหรับทีม platform อยู่ที่ `docs/GAME-SPEC.md`

## โครงสร้าง

```
shared/            ใช้ทั้ง server และ client (ไม่มี three / DOM / node)
  constants.ts     ตัวเลขปรับเกมทั้งหมด + ด่าน
  protocol.ts      type ของทุกข้อความ
  rules.ts         rules engine: Terrain, Match (สุ่มผ่าน rng ที่ส่งเข้ามา)
  encode.ts        แปลง Match เป็น snapshot ขนาดเล็ก
  rules.test.ts
server/
  index.ts         http (เสิร์ฟ dist) + WebSocket + loop 60Hz แบบ fixed-step
  rooms.ts         RoomManager: quick match, โค้ดห้อง, join/resume, จำกัดห้องต่อ IP
  room.ts          Room: lobby → playing → ended, host, ready, reconnect, ส่งผล
  bot.ts           บอทขับรถถังผู้เล่น (เติมที่ว่าง / แทนคนหลุด)
  platform/        PlatformAdapter: local.ts, naka.ts, naka-platform.ts (จาก kit)
client/
  index.html
  src/main.ts      boot + ต่อทุกส่วนเข้าด้วยกัน
  src/net.ts       WebSocket + reconnect + ping
  src/lobby.ts     เมนู / สร้างห้อง / ห้องรอ / ผลอันดับ
  src/game.ts      buffer snapshot, interpolation, HUD
  src/input.ts     คีย์บอร์ด + ปุ่มสัมผัส
  src/audio.ts     เสียงสังเคราะห์ด้วย Web Audio
  src/render/      ฉาก Three.js (assets.ts โหลดโมเดล, scene.ts วาดฉาก/ระเบิด)
  public/models/   brickfront.glb (โมเดล 3D ที่ Blender สร้าง)
tools/blender/     build_models.py (สคริปต์สร้างโมเดล) + brickfront.blend
scripts/           bots.ts, fake-platform.ts
docs/              GAME-SPEC.md, GAME-STARTER.md
classic/           BRICKFRONT เวอร์ชันไฟล์เดียวแบบเดิม (Canvas 2D, เล่นคนเดียว)
```

กฎ: logic เกมอยู่ `shared/` · server ตัดสินทุกอย่าง · client ส่งแค่ input (`{t:'in', d, f}`) และวาดผล

## Netcode

server จำลองเกม 60 ครั้ง/วิ ส่ง snapshot 20 ครั้ง/วิ · client วาดย้อนหลัง ~90ms แล้ว interpolate ให้ลื่น · อิฐที่แตก/เสียง/ระเบิด เล่นตามเวลาของ snapshot · ข้อความเกิน 40/วิ ถูกตัด, payload สูงสุด 4KB, สุ่มทุกอย่างด้วย `crypto`

## ปรับความยาก / เพิ่มด่าน

ทุกอย่างอยู่ใน `shared/constants.ts`:

- **จำนวนศัตรู**: `enemies` ของแต่ละด่าน, `ENEMY.extraPerPlayer`, `ENEMY.maxOnScreenBase`
- **ความเร็วการบุก**: `ENEMY.spawnInterval`, `intervalStepPerStage`, `minSpawnInterval`
- **ความแรงศัตรู**: `ENEMY_TYPES.<kind>` (`speed`, `bulletSpeed`, `hp`, `score`)
- **AI**: `AI.fireMin/fireMax` (ยิงถี่), `AI.baseBias` (พุ่งหา beacon), `AI.playerBias` (ไล่ผู้เล่น)
- **ผู้เล่น**: `PLAYER.lives`, `speed`, `shieldTime`, `levels`, `MATCH.friendlyStun`
- **power-up**: `BONUS.flashingAt`, `POWERUPS.weights`, `helmetTime`, `clockTime`, `shovelTime`
- **ความยาวแมตช์**: `MATCH.stages` (ค่าเริ่มต้นของห้อง), `MATCH.clearBonus`

เพิ่มด่าน: ก๊อป entry ใน `STAGES` ตั้ง `name`, แก้ `map` (13 แถว × 13 ตัว: `.` ว่าง `B` อิฐ `S` เหล็ก `W` น้ำ `F` ป่า `I` น้ำแข็ง `[ ] ^ _` อิฐครึ่ง `{ }` เหล็กครึ่ง) และ `enemies` · beacon, กำแพง, จุดเกิดผู้เล่น 4 จุดและศัตรู 3 จุดวางให้อัตโนมัติ · `npm test` จะเช็คว่าแผนที่ถูกต้อง

## โมเดล 3D (Blender)

โมเดลทั้งหมดสร้างด้วยสคริปต์ Blender `tools/blender/build_models.py` แล้ว export เป็น `client/public/models/brickfront.glb` ไฟล์เดียว (ประมาณ 2 MB) เกมหาโมเดลจากชื่อ node:

| ชื่อใน Blender | ในเกม |
|---|---|
| `Tank_player` / `basic` / `fast` / `power` / `armor` | รถถัง แต่ละคันมีส่วน `_paint` (เกมย้อมสี: ผู้เล่นตามสีที่นั่ง, ศัตรูตามแบบ, กะพริบแดง, แช่แข็ง, HP ของ Armor) และ `_body` (ตีนตะขาบ ลำกล้อง) |
| `BrickCell` / `SteelCell` | อิฐ/เหล็ก 1 ช่องเล็ก (1/4 ของช่องใหญ่) เกมวางซ้ำทีละช่อง จึงยังแตกทีละส่วนได้ |
| `Tree_A` `Tree_B` `Tree_C` `Bush` | ป่า (สุ่มต่อช่อง บังรถถังที่อยู่ข้างใต้) |
| `Beacon` + `Beacon_crystal` / `Beacon_rubble` | beacon (คริสตัลหมุนได้ / ซากตอนถูกทำลาย) |
| `Shell` | กระสุน |
| `Ground` `Outer` `Border` `Props` | พื้นสนาม, เนินรอบสนาม, กำแพงหิน, ต้นไม้ หิน กระสอบทราย เครื่องกีดขวางรอบสนาม |

สีอยู่ใน vertex colour (ไม่มีไฟล์ texture) · พื้นเป็นสีเทาแล้วเกมย้อมเป็นหญ้า หรือทรายในด่าน 3 และ 6 · ระเบิด ควัน โล่ และ power-up วาดด้วยโค้ดใน `scene.ts` / `models.ts`

แก้โมเดล:

```bash
pip install bpy                                   # Python 3.11–3.13 (หรือใช้ Blender 4.2+ ก็ได้)
python3 tools/blender/build_models.py -- --blend  # เขียน brickfront.glb + brickfront.blend
blender -b -P tools/blender/build_models.py -- --blend   # แบบใช้โปรแกรม Blender
```

แก้ขนาด/สีรถถังที่ตาราง `TANKS` ในสคริปต์ สีอิฐที่ `BRICKS` ต้นไม้ที่ `tree_round` / `tree_pine` · จะเปิด `brickfront.blend` ดูใน Blender ก็ได้ แต่ถ้าแก้ในโปรแกรมแล้ว export เอง ให้ใช้ชื่อ node เดิม (Z ขึ้น, รถถังหันหน้า +Y) · ถ้าเปลี่ยนเฉพาะไฟล์ .blend แล้วรันสคริปต์อีกครั้ง งานที่แก้มือจะถูกเขียนทับ

## Deploy

Render / Railway / Fly, region Singapore · Build: `npm install && npm run build` · Start: `npm start` (ฟัง `$PORT`) · ต้องเป็นโฮสต์ที่ค้าง WebSocket ได้ ไม่ใช่ serverless
