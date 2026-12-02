/* =====================================================================
 *  Low-poly models built from Three.js primitives (no model or image files).
 *  1 world unit = one 16px tile. The field spans x 0..13, z 0..13; y is up.
 * ===================================================================== */
import * as THREE from 'three';
import { ENEMY_TYPES, type EnemyKind, type PowerUpKind } from '../../../shared/constants.ts';

const mat = (color: string | number, extra: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.75, metalness: 0.1, ...extra });

const TREAD = mat('#22253a', { roughness: 0.95 });
const DARK = mat('#1b1e2e');
const BARREL = mat('#d9dbe6', { metalness: 0.5, roughness: 0.4 });

export interface TankModel {
  group: THREE.Group;
  body: THREE.MeshStandardMaterial; // main colour (flashing / armor colours change it)
  treadL: THREE.Mesh;
  treadR: THREE.Mesh;
  shield: THREE.Mesh;
  sparkle: THREE.Group;
  tag: THREE.Sprite | null;
}

/** kind 'player' or an enemy kind. Shapes differ a little per kind so they read apart at a glance. */
export function makeTank(kind: EnemyKind | 'player', color: string, label?: string): TankModel {
  const group = new THREE.Group();
  const body = mat(color);
  const hull = new THREE.Group();
  group.add(hull);

  const wide = kind === 'armor' ? 0.78 : kind === 'fast' ? 0.6 : 0.68;
  const long = kind === 'fast' ? 0.92 : 0.82;
  const box = (w: number, h: number, d: number, m: THREE.Material, x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    hull.add(mesh);
    return mesh;
  };
  const treadL = box(0.2, 0.26, 0.96, TREAD, -wide / 2 - 0.08, 0.13, 0);
  const treadR = box(0.2, 0.26, 0.96, TREAD, wide / 2 + 0.08, 0.13, 0);
  box(wide, 0.24, long, body, 0, 0.24, 0);
  if (kind === 'player') box(wide * 0.5, 0.02, long * 0.9, mat('#ffffff', { emissive: '#ffffff', emissiveIntensity: 0.25 }), 0, 0.37, 0);
  if (kind === 'armor') { box(wide + 0.12, 0.1, 0.18, body, 0, 0.3, -0.36); box(wide + 0.12, 0.1, 0.18, body, 0, 0.3, 0.36); }

  const turret = new THREE.Mesh(new THREE.CylinderGeometry(kind === 'fast' ? 0.2 : 0.26, 0.3, 0.2, 8), body);
  turret.position.y = 0.46;
  turret.castShadow = true;
  hull.add(turret);
  const hatch = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.05, 8), DARK);
  hatch.position.set(0.05, 0.58, 0.08);
  hull.add(hatch);

  const barrelLen = kind === 'power' ? 0.7 : 0.55;
  const barrels = kind === 'armor' ? [-0.08, 0.08] : [0];
  for (const bx of barrels) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, barrelLen), BARREL);
    b.position.set(bx, 0.47, -barrelLen / 2 - 0.12);
    b.castShadow = true;
    hull.add(b);
  }

  // Shield bubble (helmet / spawn protection)
  const shield = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.72, 1),
    new THREE.MeshBasicMaterial({ color: '#7fe7ff', wireframe: true, transparent: true, opacity: 0.55 }),
  );
  shield.position.y = 0.35;
  shield.visible = false;
  group.add(shield);

  // Spawn sparkle: a spinning four-point star
  const sparkle = new THREE.Group();
  const starMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95, side: THREE.DoubleSide });
  for (let i = 0; i < 2; i++) {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.12), starMat);
    p.rotation.x = -Math.PI / 2;
    p.rotation.z = i * Math.PI / 2;
    sparkle.add(p);
  }
  const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.16), new THREE.MeshBasicMaterial({ color: '#9fe8ff' }));
  sparkle.add(core);
  sparkle.position.y = 0.4;
  sparkle.visible = false;
  group.add(sparkle);

  const tag = label ? makeLabel(label, color) : null;
  if (tag) { tag.position.set(0, 1.25, 0); group.add(tag); }

  return { group, body, treadL, treadR, shield, sparkle, tag };
}

/** A text sprite (name tags, score popups). */
export function makeLabel(text: string, color = '#ffffff', size = 0.42): THREE.Sprite {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  const font = 'bold 44px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + 28;
  c.width = w;
  c.height = 64;
  ctx.font = font;
  ctx.fillStyle = 'rgba(8,10,20,0.62)';
  ctx.beginPath();
  ctx.roundRect(0, 4, w, 56, 18);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  s.scale.set((size * w) / 64, size, 1);
  s.renderOrder = 10;
  return s;
}

/** The beacon the team defends: a glowing crystal on a plinth. */
export function makeBeacon() {
  const group = new THREE.Group();
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.48, 0.16, 6), mat('#3a3f5c'));
  plinth.position.y = 0.08;
  plinth.receiveShadow = true;
  group.add(plinth);
  const crystalMat = mat('#59f0d0', { emissive: '#1fd0a8', emissiveIntensity: 0.9, roughness: 0.2, metalness: 0.2 });
  const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.34), crystalMat);
  crystal.scale.y = 1.5;
  crystal.position.y = 0.65;
  crystal.castShadow = true;
  group.add(crystal);
  const light = new THREE.PointLight('#59f0d0', 1.6, 3.5, 1.5);
  light.position.y = 0.8;
  group.add(light);
  // Broken shards, shown once destroyed
  const shards = new THREE.Group();
  const shardMat = mat('#4a4f66');
  for (let i = 0; i < 5; i++) {
    const s = new THREE.Mesh(new THREE.TetrahedronGeometry(0.14 + (i % 3) * 0.04), shardMat);
    const a = (i / 5) * Math.PI * 2;
    s.position.set(Math.cos(a) * 0.25, 0.2, Math.sin(a) * 0.25);
    s.rotation.set(a, a * 2, 0);
    shards.add(s);
  }
  shards.visible = false;
  group.add(shards);
  return { group, crystal, light, shards };
}

/* ---------- power-up icons (drawn on a canvas once) ---------- */
const PU_COLORS: Record<PowerUpKind, string> = {
  star: '#ffd166', helmet: '#7fe7ff', clock: '#c7b8ff', shovel: '#ffb37a', tank: '#38c9a0', grenade: '#ff6b6b',
};

function powerUpTexture(kind: PowerUpKind) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#141729';
  g.fillRect(0, 0, 128, 128);
  g.strokeStyle = PU_COLORS[kind];
  g.lineWidth = 10;
  g.strokeRect(6, 6, 116, 116);
  g.fillStyle = PU_COLORS[kind];
  g.strokeStyle = PU_COLORS[kind];
  g.lineWidth = 9;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const cx = 64, cy = 66;
  switch (kind) {
    case 'star': {
      g.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? 18 : 42, a = -Math.PI / 2 + (i * Math.PI) / 5;
        g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      }
      g.closePath();
      g.fill();
      break;
    }
    case 'helmet':
      g.beginPath(); g.arc(cx, cy + 10, 36, Math.PI, 0); g.closePath(); g.fill();
      g.fillRect(cx - 46, cy + 8, 92, 12);
      break;
    case 'clock':
      g.beginPath(); g.arc(cx, cy, 38, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx, cy - 24); g.moveTo(cx, cy); g.lineTo(cx + 18, cy + 8); g.stroke();
      break;
    case 'shovel':
      g.beginPath(); g.moveTo(cx + 30, cy - 34); g.lineTo(cx - 6, cy + 2); g.stroke();
      g.beginPath(); g.moveTo(cx - 2, cy - 10); g.lineTo(cx + 12, cy + 4); g.lineTo(cx - 14, cy + 36); g.lineTo(cx - 34, cy + 16); g.closePath(); g.fill();
      break;
    case 'tank':
      g.fillRect(cx - 34, cy - 4, 68, 30);
      g.fillRect(cx - 18, cy - 22, 36, 20);
      g.fillRect(cx - 4, cy - 44, 8, 26);
      break;
    case 'grenade':
      g.beginPath(); g.arc(cx, cy + 8, 32, 0, Math.PI * 2); g.fill();
      g.fillRect(cx - 10, cy - 36, 20, 16);
      g.beginPath(); g.moveTo(cx + 8, cy - 32); g.quadraticCurveTo(cx + 34, cy - 46, cx + 30, cy - 20); g.stroke();
      break;
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const puCache = new Map<PowerUpKind, THREE.Material>();
export function makePowerUp(kind: PowerUpKind) {
  let m = puCache.get(kind);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ map: powerUpTexture(kind), emissive: '#ffffff', emissiveMap: powerUpTexture(kind), emissiveIntensity: 0.55, roughness: 0.5 });
    puCache.set(kind, m);
  }
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8), m);
  mesh.castShadow = true;
  return mesh;
}

export const enemyColor = (kind: EnemyKind, hp: number) => {
  const d = ENEMY_TYPES[kind];
  return d.hpColors ? d.hpColors[Math.max(1, Math.min(hp, d.hpColors.length)) - 1] : d.color;
};
