/* =====================================================================
 *  Small things drawn in code: power-up boxes and text labels.
 *  Tanks, terrain, trees, the beacon and shells are Blender models (assets.ts).
 *  1 world unit = one 16px tile. The field spans x 0..13, z 0..13; y is up.
 * ===================================================================== */
import * as THREE from 'three';
import type { PowerUpKind } from '../../../shared/constants.ts';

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
