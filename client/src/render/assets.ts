/* =====================================================================
 *  3D models made in Blender (tools/blender/build_models.py) and exported
 *  to client/public/models/brickfront.glb. This file loads them once and
 *  hands out copies. Colours are vertex colours; materials are set here.
 *  Blender's +Y is the game's "up" (-z), so a tank faces -z at rotation 0.
 * ===================================================================== */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { EnemyKind } from '../../../shared/constants.ts';

export type TankKind = EnemyKind | 'player';

const std = (p: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial({ vertexColors: true, ...p });

/** Shared materials, by the material name used in Blender. */
export const MATS = {
  VCol: std({ roughness: 0.85 }),
  Metal: std({ roughness: 0.5, metalness: 0.35 }),
  Steel: std({ roughness: 0.45, metalness: 0.2 }),
  Glow: std({ roughness: 0.2, emissive: '#2fe0bd', emissiveIntensity: 1.1 }),
  /** Ground and the land around the field: grey vertex colours tinted per stage. */
  Ground: std({ roughness: 1, color: '#86c45e' }),
};

export class Assets {
  private nodes = new Map<string, THREE.Object3D>();

  constructor(root: THREE.Object3D) {
    root.traverse((o) => {
      if (o.name) this.nodes.set(o.name, o);
      if (o instanceof THREE.Mesh) {
        const name = (o.material as THREE.Material).name as keyof typeof MATS;
        o.material = MATS[name] ?? MATS.VCol;
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
  }

  node(name: string): THREE.Object3D {
    const n = this.nodes.get(name);
    if (!n) throw new Error(`model "${name}" missing from brickfront.glb`);
    return n;
  }

  geometry(name: string): THREE.BufferGeometry {
    return (this.node(name) as THREE.Mesh).geometry;
  }

  /** A copy of a model sitting at the origin (geometry is shared, not copied). */
  copy(name: string): THREE.Object3D {
    const c = this.node(name).clone();
    c.position.set(0, 0, 0);
    return c;
  }

  /** A tank. Its "paint" parts get their own material so each tank can be tinted. */
  tank(kind: TankKind): { model: THREE.Object3D; paint: THREE.MeshStandardMaterial } {
    const model = this.copy(`Tank_${kind}`);
    const paint = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.2 });
    model.traverse((o) => {
      if (o instanceof THREE.Mesh && o.name.endsWith('_paint')) o.material = paint;
    });
    return { model, paint };
  }
}

export function loadAssets(): Promise<Assets> {
  return new GLTFLoader().loadAsync('./models/brickfront.glb').then((g) => new Assets(g.scene));
}
