/* =====================================================================
 *  The 3D view. Knows nothing about rules or the network: game.ts hands it
 *  positions (already interpolated) and events, and it draws them.
 *  Field pixels -> world units: x / 16 (one tile = one unit), field y -> world z.
 * ===================================================================== */
import * as THREE from 'three';
import { BASE_POS, BONUS, CELL, CELLS, GRID, TILE, type EnemyKind, type PowerUpKind } from '../../../shared/constants.ts';
import { T } from '../../../shared/rules.ts';
import { enemyColor, makeBeacon, makeLabel, makePowerUp, makeTank, type TankModel } from './models.ts';

const U = 1 / TILE; // px -> world
const C = CELL * U; // one terrain cell in world units (0.25)
const DIR_ROT = [0, -Math.PI / 2, Math.PI, Math.PI / 2]; // up, right, down, left

export interface DrawTank {
  id: number;
  x: number; // px, top-left
  y: number;
  dir: number;
  kind: EnemyKind | 'player';
  seat: number;
  hp: number;
  spawning: boolean;
  shield: boolean;
  moving: boolean;
  bonus: boolean;
  stunned: boolean;
  frozen: boolean;
  color: string; // players: seat colour
  label?: string;
}

interface Fx { mesh: THREE.Object3D; t: number; dur: number; kind: 'boom' | 'pop' | 'spark'; big?: boolean }

export class World {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200);
  private terrainCells = new Uint8Array(CELLS * CELLS);
  private terrainDirty = true;
  private layers: Record<number, THREE.InstancedMesh> = {};
  private beacon = makeBeacon();
  private tanks = new Map<number, TankModel & { key: string }>();
  private bullets = new Map<number, THREE.Mesh>();
  private bulletGeo = new THREE.SphereGeometry(0.09, 8, 6);
  private bulletMat = [new THREE.MeshBasicMaterial({ color: '#fff6d6' }), new THREE.MeshBasicMaterial({ color: '#ff9a7a' })];
  private powerUp: { id: number; mesh: THREE.Mesh } | null = null;
  private fx: Fx[] = [];
  private waterMat!: THREE.MeshStandardMaterial;
  private time = 0;
  private shake = 0;
  private lowPower: boolean;

  constructor(canvas: HTMLCanvasElement) {
    this.lowPower = matchMedia('(pointer: coarse)').matches;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !this.lowPower, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.lowPower ? 1.5 : 2));
    this.renderer.shadowMap.enabled = !this.lowPower;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.scene.background = new THREE.Color('#0b0d19');
    this.scene.fog = new THREE.Fog('#0b0d19', 30, 60);

    // Lights
    this.scene.add(new THREE.HemisphereLight('#c9d6ff', '#1a1c2c', 1.4));
    const sun = new THREE.DirectionalLight('#fff1dd', 2.2);
    sun.position.set(-5, 14, 4);
    sun.target.position.set(6.5, 0, 6.5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -10, right: 10, top: 10, bottom: -10, near: 1, far: 40 });
    sun.shadow.bias = -0.0015;
    this.scene.add(sun, sun.target);

    this.buildBoard();
    this.buildTerrainLayers();
    this.beacon.group.position.set((BASE_POS[0] + 0.5), 0, (BASE_POS[1] + 0.5));
    this.scene.add(this.beacon.group);
    this.resize();
  }

  /** Ground, frame and a faint tile grid. */
  private buildBoard() {
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(GRID, GRID), new THREE.MeshStandardMaterial({ color: '#141726', roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(GRID / 2, 0, GRID / 2);
    ground.receiveShadow = true;
    this.scene.add(ground);
    const grid = new THREE.GridHelper(GRID, GRID, '#232740', '#1c2034');
    grid.position.set(GRID / 2, 0.002, GRID / 2);
    this.scene.add(grid);
    // A raised frame around the field
    const frameMat = new THREE.MeshStandardMaterial({ color: '#232740', roughness: 0.9, flatShading: true });
    const w = 0.5;
    for (const [x, z, sx, sz] of [
      [GRID / 2, -w / 2, GRID + w * 2, w], [GRID / 2, GRID + w / 2, GRID + w * 2, w],
      [-w / 2, GRID / 2, w, GRID], [GRID + w / 2, GRID / 2, w, GRID],
    ]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(sx, 0.4, sz), frameMat);
      m.position.set(x, 0.2, z);
      m.receiveShadow = true;
      this.scene.add(m);
    }
    const under = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ color: '#0d0f1d', roughness: 1 }));
    under.rotation.x = -Math.PI / 2;
    under.position.set(GRID / 2, -0.01, GRID / 2);
    this.scene.add(under);
  }

  /** One InstancedMesh per terrain type; instances are rebuilt when cells change. */
  private buildTerrainLayers() {
    const n = CELLS * CELLS;
    const make = (geo: THREE.BufferGeometry, material: THREE.Material, shadows: boolean) => {
      const m = new THREE.InstancedMesh(geo, material, n);
      m.count = 0;
      m.castShadow = shadows;
      m.receiveShadow = true;
      m.frustumCulled = false;
      this.scene.add(m);
      return m;
    };
    const std = (color: string, p: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.85, ...p });
    this.layers[T.BRICK] = make(new THREE.BoxGeometry(C * 0.94, 0.5, C * 0.94), std('#ffffff'), true);
    this.layers[T.STEEL] = make(new THREE.BoxGeometry(C * 0.98, 0.56, C * 0.98), std('#9aa6b8', { metalness: 0.6, roughness: 0.35 }), true);
    this.waterMat = std('#2a6fd6', { emissive: '#103a7a', emissiveIntensity: 0.6, roughness: 0.15, metalness: 0.2 });
    this.layers[T.WATER] = make(new THREE.BoxGeometry(C, 0.06, C), this.waterMat, false);
    this.layers[T.ICE] = make(new THREE.BoxGeometry(C, 0.03, C), std('#cfe9ff', { roughness: 0.1, metalness: 0.1 }), false);
    this.layers[T.FOREST] = make(new THREE.BoxGeometry(C * 1.18, 0.34, C * 1.18), std('#ffffff'), true);
  }

  setTerrain(cells: Uint8Array) {
    this.terrainCells.set(cells);
    this.terrainDirty = true;
  }

  changeTerrain(changes: number[]) {
    for (let i = 0; i + 1 < changes.length; i += 2) this.terrainCells[changes[i]] = changes[i + 1];
    if (changes.length) this.terrainDirty = true;
  }

  private rebuildTerrain() {
    this.terrainDirty = false;
    const m = new THREE.Matrix4(), col = new THREE.Color();
    const counts: Record<number, number> = {};
    for (const k in this.layers) counts[k] = 0;
    const brickA = new THREE.Color('#c8643c'), brickB = new THREE.Color('#a84f30'), mortar = new THREE.Color('#e08a5a');
    const leafA = new THREE.Color('#2f8f4e'), leafB = new THREE.Color('#1f6b3a'), leafC = new THREE.Color('#3aa35c');
    for (let cy = 0; cy < CELLS; cy++) {
      for (let cx = 0; cx < CELLS; cx++) {
        const t = this.terrainCells[cy * CELLS + cx];
        const layer = this.layers[t];
        if (!layer) continue;
        const i = counts[t]++;
        const x = (cx + 0.5) * C, z = (cy + 0.5) * C;
        let y = 0;
        if (t === T.BRICK) y = 0.25;
        else if (t === T.STEEL) y = 0.28;
        else if (t === T.WATER) y = 0.0;
        else if (t === T.ICE) y = 0.015;
        else if (t === T.FOREST) y = 0.78 + (((cx * 7 + cy * 13) % 5) * 0.03);
        m.makeTranslation(x, y, z);
        layer.setMatrixAt(i, m);
        if (t === T.BRICK) {
          // Alternate rows like brick courses
          const odd = ((cy >> 1) + (cx >> 1) * ((cy & 2) ? 1 : 0)) & 1;
          col.copy(((cx + (cy & 1)) & 1) ? brickA : odd ? brickB : mortar);
          layer.setColorAt(i, col);
        } else if (t === T.FOREST) {
          const h = (cx * 31 + cy * 17) % 3;
          layer.setColorAt(i, h === 0 ? leafA : h === 1 ? leafB : leafC);
        }
      }
    }
    for (const k in this.layers) {
      const l = this.layers[k];
      l.count = counts[k];
      l.instanceMatrix.needsUpdate = true;
      if (l.instanceColor) l.instanceColor.needsUpdate = true;
    }
  }

  setBeacon(destroyed: boolean) {
    this.beacon.crystal.visible = !destroyed;
    this.beacon.light.visible = !destroyed;
    this.beacon.shards.visible = destroyed;
  }

  /* ---------- entities ---------- */
  setTanks(list: DrawTank[], tick: number) {
    const seen = new Set<number>();
    for (const d of list) {
      seen.add(d.id);
      const key = `${d.kind}|${d.color}|${d.label ?? ''}`;
      let t = this.tanks.get(d.id);
      if (t && t.key !== key) { this.scene.remove(t.group); this.tanks.delete(d.id); t = undefined; }
      if (!t) {
        const model = makeTank(d.kind, d.color, d.label);
        t = Object.assign(model, { key });
        this.tanks.set(d.id, t);
        this.scene.add(t.group);
      }
      t.group.position.set((d.x + 8) * U, 0, (d.y + 8) * U);
      t.group.children[0].rotation.y = DIR_ROT[d.dir];
      const hull = t.group.children[0];
      hull.visible = !d.spawning && !(d.stunned && (tick >> 2) & 1);
      t.sparkle.visible = d.spawning;
      if (d.spawning) { t.sparkle.rotation.y = this.time * 6; t.sparkle.scale.setScalar(0.5 + 0.5 * Math.abs(Math.sin(this.time * 9))); }
      t.shield.visible = d.shield && !d.spawning;
      if (t.shield.visible) { t.shield.rotation.y = this.time * 2.5; t.shield.rotation.x = this.time * 1.3; }
      if (t.tag) t.tag.visible = !d.spawning;
      // colour: flashing bonus tanks, armor wear, frozen tint
      let colour = d.kind === 'player' ? d.color : enemyColor(d.kind, d.hp);
      if (d.bonus && (tick >> 3) & 1) colour = BONUS.flashColor;
      t.body.color.set(colour);
      t.body.emissive.set(d.frozen ? '#5a8cff' : '#000000');
      t.body.emissiveIntensity = d.frozen ? 0.35 : 0;
      // tread wobble while driving
      const bob = d.moving ? Math.sin(this.time * 40) * 0.012 : 0;
      hull.position.y = bob;
    }
    for (const [id, t] of this.tanks) if (!seen.has(id)) { this.scene.remove(t.group); this.tanks.delete(id); }
  }

  setBullets(list: { id: number; x: number; y: number; team: number }[]) {
    const seen = new Set<number>();
    for (const b of list) {
      seen.add(b.id);
      let m = this.bullets.get(b.id);
      if (!m) {
        m = new THREE.Mesh(this.bulletGeo, this.bulletMat[b.team] ?? this.bulletMat[0]);
        this.bullets.set(b.id, m);
        this.scene.add(m);
      }
      m.position.set(b.x * U, 0.47, b.y * U);
    }
    for (const [id, m] of this.bullets) if (!seen.has(id)) { this.scene.remove(m); this.bullets.delete(id); }
  }

  setPowerUp(p: { id: number; kind: PowerUpKind; x: number; y: number; blink: boolean } | null) {
    if (this.powerUp && (!p || p.id !== this.powerUp.id)) { this.scene.remove(this.powerUp.mesh); this.powerUp = null; }
    if (!p) return;
    if (!this.powerUp) {
      this.powerUp = { id: p.id, mesh: makePowerUp(p.kind) };
      this.scene.add(this.powerUp.mesh);
    }
    const m = this.powerUp.mesh;
    m.position.set((p.x + 8) * U, 0.75 + Math.sin(this.time * 3) * 0.12, (p.y + 8) * U);
    m.rotation.y = this.time * 1.5;
    m.visible = !(p.blink && Math.floor(this.time * 8) % 2);
  }

  /* ---------- effects ---------- */
  explode(x: number, y: number, big: boolean) {
    const mesh = new THREE.Mesh(
      new THREE.IcosahedronGeometry(big ? 0.55 : 0.22, 1),
      new THREE.MeshBasicMaterial({ color: big ? '#ffb347' : '#ffe9a8', transparent: true, opacity: 1 }),
    );
    mesh.position.set(x * U, big ? 0.5 : 0.45, y * U);
    this.scene.add(mesh);
    this.fx.push({ mesh, t: 0, dur: big ? 0.5 : 0.22, kind: 'boom', big });
    if (big) {
      this.shake = Math.max(this.shake, 0.18);
      for (let i = 0; i < 8; i++) {
        const s = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, 0.09), new THREE.MeshBasicMaterial({ color: i % 2 ? '#ff7a3d' : '#ffd166', transparent: true }));
        s.position.copy(mesh.position);
        s.userData.v = new THREE.Vector3((Math.random() - 0.5) * 5, 2 + Math.random() * 3, (Math.random() - 0.5) * 5);
        this.scene.add(s);
        this.fx.push({ mesh: s, t: 0, dur: 0.7, kind: 'spark' });
      }
    }
  }

  popup(x: number, y: number, text: string) {
    const s = makeLabel(text, '#ffd166', 0.38);
    s.position.set(x * U, 1.1, y * U);
    this.scene.add(s);
    this.fx.push({ mesh: s, t: 0, dur: 0.9, kind: 'pop' });
  }

  private updateFx(dt: number) {
    for (const f of this.fx) {
      f.t += dt;
      const k = Math.min(1, f.t / f.dur);
      const m = f.mesh as THREE.Mesh;
      const material = m.material as THREE.Material & { opacity: number };
      if (f.kind === 'boom') { m.scale.setScalar(0.6 + k * (f.big ? 1.6 : 1.2)); material.opacity = 1 - k; }
      else if (f.kind === 'spark') {
        const v = m.userData.v as THREE.Vector3;
        v.y -= 12 * dt;
        m.position.addScaledVector(v, dt);
        material.opacity = 1 - k;
      } else { m.position.y += dt * 0.8; material.opacity = 1 - k * k; }
    }
    for (const f of this.fx) if (f.t >= f.dur) this.scene.remove(f.mesh);
    this.fx = this.fx.filter((f) => f.t < f.dur);
  }

  /* ---------- frame ---------- */
  resize() {
    const w = this.renderer.domElement.clientWidth || window.innerWidth;
    const h = this.renderer.domElement.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // Fit the whole field: back the camera off until both width and depth fit.
    const tilt = 0.95; // radians from horizontal
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * this.camera.aspect);
    const need = GRID + 1.6;
    const dist = Math.max((need * 0.62) / Math.tan(vfov / 2), (need * 0.56) / Math.tan(hfov / 2));
    const cx = GRID / 2, cz = GRID / 2 + 0.35;
    this.camera.position.set(cx, Math.sin(tilt) * dist, cz + Math.cos(tilt) * dist);
    this.camera.lookAt(cx, 0, cz);
    this.camera.updateProjectionMatrix();
  }

  render(dt: number) {
    this.time += dt;
    if (this.terrainDirty) this.rebuildTerrain();
    this.updateFx(dt);
    this.beacon.crystal.rotation.y += dt * 1.2;
    this.beacon.crystal.position.y = 0.65 + Math.sin(this.time * 2) * 0.05;
    this.waterMat.emissiveIntensity = 0.45 + Math.sin(this.time * 2.2) * 0.2;
    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - dt);
      const base = this.camera.position.clone(), s = this.shake * 0.5;
      this.camera.position.x += (Math.random() - 0.5) * s;
      this.camera.position.z += (Math.random() - 0.5) * s;
      this.renderer.render(this.scene, this.camera);
      this.camera.position.copy(base);
      return;
    }
    this.renderer.render(this.scene, this.camera);
  }

  /** Removes all tanks, bullets and effects (new match). */
  clear() {
    this.setTanks([], 0);
    this.setBullets([]);
    this.setPowerUp(null);
    for (const f of this.fx) this.scene.remove(f.mesh);
    this.fx = [];
  }
}

