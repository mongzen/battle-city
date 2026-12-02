/* =====================================================================
 *  The 3D view. Knows nothing about rules or the network: game.ts hands it
 *  positions (already interpolated) and events, and it draws them.
 *  Field pixels -> world units: x / 16 (one tile = one unit), field y -> world z.
 *  Models come from Blender (assets.ts); until they load, the field is empty.
 * ===================================================================== */
import * as THREE from 'three';
import { BASE_POS, CELL, CELLS, ENEMY_TYPES, GRID, TILE, type EnemyKind, type PowerUpKind } from '../../../shared/constants.ts';
import { T } from '../../../shared/rules.ts';
import { Assets, MATS, loadAssets } from './assets.ts';
import { makeLabel, makePowerUp } from './models.ts';

const U = 1 / TILE; // px -> world
const C = CELL * U; // one terrain cell in world units (0.25)
// Models face -z ("up" on the field) at rotation 0. Order: up, right, down, left.
const DIR_ROT = [0, -Math.PI / 2, Math.PI, Math.PI / 2];
/** Stages drawn on sand instead of grass (by STAGES index). */
const SAND_STAGES = new Set([2, 5]);
const GRASS = new THREE.Color('#86c45e');
const SAND = new THREE.Color('#e3c98f');
const TREES = ['Tree_A', 'Tree_B', 'Tree_C', 'Tree_A', 'Bush'];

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

interface TankView {
  key: string;
  group: THREE.Group;
  hull: THREE.Object3D; // turns with the tank's direction
  paint: THREE.MeshStandardMaterial;
  shield: THREE.Group;
  sparkle: THREE.Group;
  tag: THREE.Sprite | null;
}

interface Puff { mesh: THREE.Mesh; vel: THREE.Vector3; spin: number }
interface Fx {
  root: THREE.Object3D;
  t: number;
  dur: number;
  kind: 'boom' | 'pop';
  size: number;
  ball?: THREE.Mesh;
  core?: THREE.Mesh;
  puffs?: Puff[];
}

/* shared effect geometry */
const BALL = new THREE.IcosahedronGeometry(0.5, 1);
const PUFF = new THREE.IcosahedronGeometry(0.5, 0);
const FLAT = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
const SHIELD_RING = new THREE.TorusGeometry(0.62, 0.025, 6, 32).rotateX(Math.PI / 2);
const SHIELD_DOME = new THREE.SphereGeometry(0.64, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);

export class World {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200);
  private assets: Assets | null = null;
  private terrainCells = new Uint8Array(CELLS * CELLS);
  private terrainDirty = true;
  private layers: Record<number, THREE.InstancedMesh> = {};
  private beacon: { group: THREE.Object3D; crystal: THREE.Object3D; rubble: THREE.Object3D; light: THREE.PointLight } | null = null;
  private beaconDown = false;
  private tanks = new Map<number, TankView>();
  private bullets = new Map<number, THREE.Object3D>();
  private shellMats = [
    new THREE.MeshStandardMaterial({ color: '#ffe08a', emissive: '#ffb02e', emissiveIntensity: 1.4, roughness: 0.4 }),
    new THREE.MeshStandardMaterial({ color: '#ff9a7a', emissive: '#ff3d1f', emissiveIntensity: 1.4, roughness: 0.4 }),
  ];
  private forest = new THREE.Group();
  private stageIndex = 0;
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
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    const sky = new THREE.Color('#9cc6e6');
    this.scene.background = sky;
    this.scene.fog = new THREE.Fog(sky, 28, 55);

    // Lights: soft sky fill plus a warm sun with shadows
    this.scene.add(new THREE.HemisphereLight('#e4f1ff', '#4d5a36', 1.5));
    const sun = new THREE.DirectionalLight('#fff0d6', 2.6);
    sun.position.set(-4, 14, 3);
    sun.target.position.set(GRID / 2, 0, GRID / 2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -11, right: 11, top: 11, bottom: -11, near: 1, far: 40 });
    sun.shadow.bias = -0.0008;
    sun.shadow.normalBias = 0.02;
    this.scene.add(sun, sun.target);

    this.buildWaterAndIce();
    this.scene.add(this.forest);
    this.resize();
    loadAssets()
      .then((a) => this.useAssets(a))
      .catch((e) => console.error('3D models failed to load', e));
  }

  /** Everything that needs the Blender models: ground, border, bricks, steel, beacon. */
  private useAssets(a: Assets) {
    this.assets = a;
    for (const name of ['Ground', 'Outer']) {
      const m = a.copy(name) as THREE.Mesh;
      m.material = MATS.Ground;
      m.castShadow = false;
      this.scene.add(m);
    }
    this.scene.add(a.copy('Border'), a.copy('Props'));

    const make = (geo: THREE.BufferGeometry, material: THREE.Material) => {
      const m = new THREE.InstancedMesh(geo, material, CELLS * CELLS);
      m.count = 0;
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
      m.setColorAt(0, new THREE.Color(1, 1, 1)); // creates the per-instance colour buffer
      this.scene.add(m);
      return m;
    };
    this.layers[T.BRICK] = make(a.geometry('BrickCell'), MATS.VCol);
    this.layers[T.STEEL] = make(a.geometry('SteelCell'), MATS.Steel);

    const b = a.copy('Beacon');
    b.position.set(BASE_POS[0] + 0.5, 0, BASE_POS[1] + 0.5);
    const light = new THREE.PointLight('#59f0d0', 2.2, 3.5, 1.5);
    light.position.y = 0.9;
    b.add(light);
    this.scene.add(b);
    this.beacon = { group: b, crystal: b.getObjectByName('Beacon_crystal')!, rubble: b.getObjectByName('Beacon_rubble')!, light };
    this.setBeacon(this.beaconDown);
    this.setStage(this.stageIndex);
    this.terrainDirty = true;
  }

  /** Water and ice are flat cells drawn in code (the water glow pulses, see render()). */
  private buildWaterAndIce() {
    const make = (geo: THREE.BufferGeometry, material: THREE.Material) => {
      const m = new THREE.InstancedMesh(geo, material, CELLS * CELLS);
      m.count = 0;
      m.receiveShadow = true;
      m.frustumCulled = false;
      this.scene.add(m);
      return m;
    };
    this.waterMat = new THREE.MeshStandardMaterial({ color: '#2f86d0', emissive: '#0e3f7a', emissiveIntensity: 0.5, roughness: 0.08, metalness: 0.3, transparent: true, opacity: 0.92 });
    this.layers[T.WATER] = make(new THREE.BoxGeometry(C, 0.05, C), this.waterMat);
    this.layers[T.ICE] = make(new THREE.BoxGeometry(C, 0.03, C), new THREE.MeshStandardMaterial({ color: '#dff3ff', roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.85 }));
  }

  /** Grass for most stages, sand for some (see SAND_STAGES). */
  setStage(stageIndex: number) {
    this.stageIndex = stageIndex;
    MATS.Ground.color.copy(SAND_STAGES.has(stageIndex) ? SAND : GRASS);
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
    if (!this.assets) return;
    this.terrainDirty = false;
    const m = new THREE.Matrix4();
    const tint = new THREE.Color();
    const counts: Record<number, number> = {};
    for (const k in this.layers) counts[k] = 0;
    const forestTiles = new Set<number>();
    for (let cy = 0; cy < CELLS; cy++) {
      for (let cx = 0; cx < CELLS; cx++) {
        const t = this.terrainCells[cy * CELLS + cx];
        if (t === T.FOREST) forestTiles.add((cy >> 2) * GRID + (cx >> 2));
        const layer = this.layers[t];
        if (!layer) continue;
        const i = counts[t]++;
        const x = (cx + 0.5) * C, z = (cy + 0.5) * C;
        m.makeTranslation(x, t === T.WATER ? 0.012 : t === T.ICE ? 0.015 : 0, z);
        layer.setMatrixAt(i, m);
        if (t === T.BRICK || t === T.STEEL) {
          // a little variation between cells so walls don't look stamped
          const h = ((cx * 73856093) ^ (cy * 19349663)) >>> 0;
          tint.setScalar(t === T.BRICK ? 0.9 + (h % 13) / 100 : 0.95 + (h % 7) / 100);
          layer.setColorAt(i, tint);
        }
      }
    }
    // Trees: one Blender tree per forest tile, varied a little; they hide tanks underneath.
    this.forest.clear();
    for (const k of forestTiles) {
      const tx = k % GRID, tz = Math.floor(k / GRID);
      const h = (tx * 31 + tz * 17) % 11;
      const tree = this.assets.copy(TREES[h % TREES.length]);
      tree.position.set(tx + 0.5 + ((h % 3) - 1) * 0.06, 0, tz + 0.5 + ((h % 2) - 0.5) * 0.08);
      tree.rotation.y = h * 0.9;
      tree.scale.setScalar(1.05 + (h % 4) * 0.05);
      this.forest.add(tree);
    }
    for (const k in this.layers) {
      const l = this.layers[k];
      l.count = counts[k];
      l.instanceMatrix.needsUpdate = true;
      if (l.instanceColor) l.instanceColor.needsUpdate = true;
    }
  }

  setBeacon(destroyed: boolean) {
    this.beaconDown = destroyed;
    if (!this.beacon) return;
    this.beacon.crystal.visible = !destroyed;
    this.beacon.light.visible = !destroyed;
    this.beacon.rubble.visible = destroyed;
  }

  /* ---------- entities ---------- */
  private makeTank(d: DrawTank, key: string): TankView {
    const { model, paint } = this.assets!.tank(d.kind);
    const group = new THREE.Group();
    const hull = new THREE.Group();
    hull.add(model);
    group.add(hull);
    if (d.kind === 'player') paint.color.set(d.color);

    const shield = new THREE.Group();
    shield.add(new THREE.Mesh(SHIELD_RING, new THREE.MeshBasicMaterial({ color: '#7fe7ff', transparent: true, opacity: 0.9 })));
    shield.add(new THREE.Mesh(SHIELD_DOME, new THREE.MeshBasicMaterial({ color: '#7fe7ff', transparent: true, opacity: 0.16, depthWrite: false })));
    shield.position.y = 0.05;
    shield.visible = false;
    group.add(shield);

    const sparkle = new THREE.Group();
    const starMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95 });
    for (let i = 0; i < 2; i++) {
      const p = new THREE.Mesh(FLAT, starMat);
      p.scale.set(i ? 0.12 : 1.1, 1, i ? 1.1 : 0.12);
      sparkle.add(p);
    }
    sparkle.position.y = 0.3;
    sparkle.visible = false;
    group.add(sparkle);

    const tag = d.label ? makeLabel(d.label, d.color) : null;
    if (tag) { tag.position.set(0, 1.25, -0.3); group.add(tag); }
    return { key, group, hull, paint, shield, sparkle, tag };
  }

  setTanks(list: DrawTank[], tick: number) {
    const seen = new Set<number>();
    if (this.assets) for (const d of list) {
      seen.add(d.id);
      const key = `${d.kind}|${d.color}|${d.label ?? ''}`;
      let t = this.tanks.get(d.id);
      if (t && t.key !== key) { this.scene.remove(t.group); this.tanks.delete(d.id); t = undefined; }
      if (!t) {
        t = this.makeTank(d, key);
        this.tanks.set(d.id, t);
        this.scene.add(t.group);
      }
      t.group.position.set((d.x + 8) * U, 0, (d.y + 8) * U);
      t.hull.rotation.y = DIR_ROT[d.dir];
      t.hull.visible = !d.spawning && !(d.stunned && (tick >> 2) & 1);
      t.sparkle.visible = d.spawning;
      if (d.spawning) { t.sparkle.rotation.y = this.time * 6; t.sparkle.scale.setScalar(0.5 + 0.5 * Math.abs(Math.sin(this.time * 9))); }
      t.shield.visible = d.shield && !d.spawning;
      if (t.shield.visible) { t.shield.rotation.y = this.time * 2; t.shield.scale.setScalar(1 + Math.sin(this.time * 12) * 0.04); }
      if (t.tag) t.tag.visible = !d.spawning;
      if (d.kind !== 'player') this.tintEnemy(t.paint, d, tick);
      // a little rock and judder while the tracks turn
      t.hull.position.y = d.moving ? Math.abs(Math.sin(this.time * 30)) * 0.012 : 0;
      t.hull.rotation.x = d.moving ? Math.sin(this.time * 18) * 0.012 : 0;
    }
    for (const [id, t] of this.tanks) if (!seen.has(id)) { this.scene.remove(t.group); this.tanks.delete(id); }
  }

  /** Enemy paint: the type's colour; bonus tanks flash red, frozen ones go icy, armor shows hits left. */
  private tintEnemy(paint: THREE.MeshStandardMaterial, d: DrawTank, tick: number) {
    const def = ENEMY_TYPES[d.kind as EnemyKind];
    if (d.bonus && (tick >> 3) & 1) { paint.color.set('#ff5a4a'); paint.emissive.set('#a3140a'); return; }
    paint.emissive.set('#000000');
    if (d.frozen) { paint.color.set('#bfe8ff'); paint.emissive.set('#1d4a6e'); return; }
    paint.color.set(def.hpColors && d.hp < def.hpColors.length ? def.hpColors[Math.max(1, d.hp) - 1] : def.color);
  }

  setBullets(list: { id: number; x: number; y: number; dir: number; team: number }[]) {
    const seen = new Set<number>();
    if (this.assets) for (const b of list) {
      seen.add(b.id);
      let m = this.bullets.get(b.id);
      if (!m) {
        m = this.assets.copy('Shell');
        const mat = this.shellMats[b.team === 0 ? 0 : 1];
        m.traverse((o) => { if (o instanceof THREE.Mesh) { o.material = mat; o.castShadow = false; } });
        m.scale.setScalar(1.3);
        m.rotation.y = DIR_ROT[b.dir] ?? 0;
        this.bullets.set(b.id, m);
        this.scene.add(m);
      }
      m.position.set(b.x * U, 0.34, b.y * U);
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
  /** A 3D blast: a fireball that swells and cools, plus smoke puffs. Small ones for bullet hits. */
  explode(x: number, y: number, big: boolean) {
    const size = big ? 1.5 : 0.55;
    const root = new THREE.Group();
    root.position.set(x * U, big ? 0.35 : 0.3, y * U);
    const ball = new THREE.Mesh(BALL, new THREE.MeshBasicMaterial({ color: '#ffb347', transparent: true, depthWrite: false }));
    const core = new THREE.Mesh(BALL, new THREE.MeshBasicMaterial({ color: '#fff4c2', transparent: true, depthWrite: false }));
    root.add(ball, core);
    const puffs: Puff[] = [];
    const n = big ? (this.lowPower ? 6 : 9) : 3;
    for (let i = 0; i < n; i++) {
      const g = 0.25 + Math.random() * 0.2;
      const mesh = new THREE.Mesh(PUFF, new THREE.MeshStandardMaterial({ color: new THREE.Color(g, g, g * 1.05), roughness: 1, transparent: true, depthWrite: false, flatShading: true }));
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.6;
      const sp = (big ? 1.4 : 0.6) * (0.6 + Math.random() * 0.6);
      puffs.push({ mesh, vel: new THREE.Vector3(Math.cos(a) * sp, (big ? 1.2 : 0.6) * (0.6 + Math.random()), Math.sin(a) * sp), spin: Math.random() * 4 - 2 });
      mesh.scale.setScalar(0.01);
      root.add(mesh);
    }
    this.scene.add(root);
    this.fx.push({ root, t: 0, dur: big ? 0.9 : 0.45, kind: 'boom', size, ball, core, puffs });
    if (big) this.shake = Math.max(this.shake, 0.18);
  }

  popup(x: number, y: number, text: string) {
    const s = makeLabel(text, '#ffd166', 0.38);
    s.position.set(x * U, 1.3, y * U);
    this.scene.add(s);
    this.fx.push({ root: s, t: 0, dur: 0.9, kind: 'pop', size: 1 });
  }

  private updateFx(dt: number) {
    for (const f of this.fx) {
      f.t += dt;
      const k = Math.min(1, f.t / f.dur);
      if (f.kind === 'boom' && f.ball && f.core && f.puffs) {
        const fk = Math.min(1, k * 2.2); // the fireball is quick, the smoke lingers
        const grow = 1 - (1 - fk) * (1 - fk);
        f.ball.scale.setScalar(f.size * (0.35 + 0.75 * grow));
        f.core.scale.setScalar(f.size * 0.6 * (1 - fk) + 0.001);
        const bm = f.ball.material as THREE.MeshBasicMaterial;
        bm.color.setRGB(1, 0.75 - 0.45 * fk, 0.3 - 0.25 * fk);
        bm.opacity = 1 - fk;
        (f.core.material as THREE.MeshBasicMaterial).opacity = 1 - fk;
        for (const p of f.puffs) {
          p.mesh.position.addScaledVector(p.vel, dt);
          p.vel.multiplyScalar(1 - dt * 2.5);
          p.mesh.rotation.y += p.spin * dt;
          p.mesh.scale.setScalar(f.size * (0.15 + 0.35 * Math.sqrt(k)));
          (p.mesh.material as THREE.MeshStandardMaterial).opacity = 0.85 * (1 - k);
        }
      } else {
        const s = f.root as THREE.Sprite;
        s.position.y += dt * 0.8;
        s.material.opacity = 1 - k * k;
      }
    }
    for (const f of this.fx) if (f.t >= f.dur) this.dispose(f);
    this.fx = this.fx.filter((f) => f.t < f.dur);
  }

  private dispose(f: Fx) {
    this.scene.remove(f.root);
    f.root.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.Sprite) (o.material as THREE.Material).dispose(); });
  }

  /* ---------- frame ---------- */
  resize() {
    const w = this.renderer.domElement.clientWidth || window.innerWidth;
    const h = this.renderer.domElement.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // Angled enough to show the models in 3D, steep enough to see every lane.
    const tilt = 1.02; // radians from horizontal
    const cx = GRID / 2, cz = GRID / 2 + 0.6;
    // Back off until the whole field (plus a little border) fits on screen.
    const e = 0.35;
    const corners = [
      new THREE.Vector3(-e, 0, -e), new THREE.Vector3(GRID + e, 0, -e),
      new THREE.Vector3(-e, 0, GRID + e), new THREE.Vector3(GRID + e, 0, GRID + e),
      new THREE.Vector3(-e, 0.6, -e), new THREE.Vector3(GRID + e, 0.6, -e),
    ];
    const p = new THREE.Vector3();
    for (let dist = 8; dist < 80; dist += 0.25) {
      this.camera.position.set(cx, Math.sin(tilt) * dist, cz + Math.cos(tilt) * dist);
      this.camera.lookAt(cx, 0, cz);
      this.camera.updateProjectionMatrix();
      this.camera.updateMatrixWorld();
      if (corners.every((c) => { p.copy(c).project(this.camera); return Math.abs(p.x) <= 0.98 && p.y <= 0.9 && p.y >= -0.97; })) break;
    }
    // Haze only far beyond the field, however far back the camera had to go (tall phones).
    const fog = this.scene.fog as THREE.Fog;
    const d = this.camera.position.distanceTo(new THREE.Vector3(cx, 0, cz));
    fog.near = d + 8;
    fog.far = d + 35;
  }

  render(dt: number) {
    this.time += dt;
    if (this.terrainDirty) this.rebuildTerrain();
    this.updateFx(dt);
    if (this.beacon) {
      this.beacon.crystal.rotation.y += dt * 1.2;
      this.beacon.crystal.position.y = 0.75 + Math.sin(this.time * 2) * 0.05;
      this.beacon.light.intensity = 2 + Math.sin(this.time * 3) * 0.4;
    }
    this.waterMat.emissiveIntensity = 0.4 + Math.sin(this.time * 2.2) * 0.18;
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
    for (const f of this.fx) this.dispose(f);
    this.fx = [];
  }
}
