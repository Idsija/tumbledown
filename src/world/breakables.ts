// The world that gives way. Fence rails and posts, trees and big rocks start as fixed bodies; a hard enough knock (a
// car at speed, a ram, a blast) turns one loose into a physics body that tumbles, rolls or falls over. Each piece is
// drawn as one slot in an instanced batch, so a loose piece only rewrites its own slot. A new match puts it all back.

import * as THREE from 'three/webgpu';
import { RAPIER } from '../physics';

export type PieceKind = 'rail' | 'post' | 'tree' | 'rock';

export interface Piece {
  id: number;
  kind: PieceKind;
  body: RAPIER.RigidBody;
  /** the batches it is drawn in (a tree: leaves, heart, trunk) and its slot in each */
  meshes: THREE.InstancedMesh[];
  index: number;
  /** from the body's frame to the drawn shape (scale, offsets) */
  local: THREE.Matrix4;
  /** where it stands, for finding pieces near a point; a rail is a segment from (x, z) to (x2, z2) */
  x: number;
  z: number;
  x2: number;
  z2: number;
  /** how close a car's middle must come, metres, and how fast it must be going, m/s, to knock it loose */
  reach: number;
  hitSpeed: number;
  /** how readily a blast throws it (1 = like a car) */
  blast: number;
  /** a stone on a cliff's lip: which way is over the edge (it falls that way instead of being thrown along) */
  out?: [number, number];
  broken: boolean;
  /** when it came loose, seconds of the match clock */
  brokeAt: number;
  rest: { t: RAPIER.Vector; q: RAPIER.Rotation };
  /** extra colliders added when it comes loose (a tree's crown), removed when the world is put back */
  onBreak?: (p: Piece) => RAPIER.Collider[];
  extra: RAPIER.Collider[];
}

export interface BreakEvent {
  id: number;
  vx: number;
  vy: number;
  vz: number;
  /** a push at a height above the body's origin, so trees fall over instead of sliding */
  ax: number;
  ay: number;
  az: number;
}

const CELL = 8;

export class Breakables {
  readonly pieces: Piece[] = [];
  private grid = new Map<number, Piece[]>();
  private dirty = new Set<THREE.InstancedMesh>();
  private m = new THREE.Matrix4();
  private bm = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private one = new THREE.Vector3(1, 1, 1);
  /** told about every piece that comes loose (for sound, dust, and telling other players) */
  onBreak: ((p: Piece, e: BreakEvent) => void) | null = null;
  clock = 0;

  constructor(private world: RAPIER.World) {}

  add(p: Omit<Piece, 'id' | 'broken' | 'brokeAt' | 'rest' | 'extra'>) {
    const t = p.body.translation(),
      q = p.body.rotation();
    const piece: Piece = { ...p, id: this.pieces.length, broken: false, brokeAt: 0, rest: { t: { ...t }, q: { ...q } }, extra: [] };
    this.pieces.push(piece);
    const cells = new Set<number>();
    for (const [x, z] of [
      [p.x, p.z],
      [p.x2, p.z2],
      [(p.x + p.x2) / 2, (p.z + p.z2) / 2],
    ])
      cells.add(this.key(x, z));
    for (const k of cells) {
      if (!this.grid.has(k)) this.grid.set(k, []);
      this.grid.get(k)!.push(piece);
    }
    return piece;
  }

  private key(x: number, z: number) {
    return Math.floor(x / CELL) * 4096 + Math.floor(z / CELL);
  }

  /** pieces whose cell is within r of (x, z) */
  near(x: number, z: number, r: number): Piece[] {
    const out = new Set<Piece>();
    const R = Math.ceil(r / CELL);
    const cx = Math.floor(x / CELL),
      cz = Math.floor(z / CELL);
    for (let i = -R; i <= R; i++)
      for (let j = -R; j <= R; j++) {
        const l = this.grid.get((cx + i) * 4096 + (cz + j));
        if (l) for (const p of l) out.add(p);
      }
    return [...out];
  }

  /** distance from (x, z) to the piece (to its segment, for a rail) */
  distance(p: Piece, x: number, z: number) {
    const dx = p.x2 - p.x,
      dz = p.z2 - p.z;
    const l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - p.x) * dx + (z - p.z) * dz) / l2)) : 0;
    return Math.hypot(x - (p.x + dx * t), z - (p.z + dz * t));
  }

  /** Knock a piece loose with this velocity, pushed at a point above its origin. */
  breakPiece(p: Piece, e: Omit<BreakEvent, 'id'>) {
    if (p.broken) return;
    p.broken = true;
    p.brokeAt = this.clock;
    if (p.onBreak) p.extra = p.onBreak(p);
    p.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    p.body.setLinvel({ x: e.vx, y: e.vy, z: e.vz }, true);
    // a push high up tips it over: spin about the axis across the push
    const h = e.ay;
    if (h > 0) {
      const l = Math.hypot(e.vx, e.vz) || 1;
      const k = Math.min(2.5, l / Math.max(1, h * 2));
      p.body.setAngvel({ x: (e.vz / l) * k, y: (Math.random() - 0.5) * 0.6, z: (-e.vx / l) * k }, true);
    } else {
      p.body.setAngvel({ x: (Math.random() - 0.5) * 8, y: (Math.random() - 0.5) * 8, z: (Math.random() - 0.5) * 8 }, true);
    }
    for (const m of p.meshes) {
      // the batch's bounds no longer hold a fallen piece; widen them so it isn't culled
      if (m.boundingSphere && !m.userData.widened) {
        m.boundingSphere.radius += 10;
        m.userData.widened = true;
      }
    }
    this.onBreak?.(p, { id: p.id, ...e });
  }

  /** Apply a break that happened elsewhere (another player's game). */
  apply(e: BreakEvent) {
    const p = this.pieces[e.id];
    if (p) this.breakPiece(p, e);
  }

  /** A blast at (x, y, z): pieces inside radius r are thrown outward, harder nearer the middle. */
  explode(x: number, y: number, z: number, r: number, power: number) {
    for (const p of this.near(x, z, r + 2)) {
      if (p.broken) continue;
      const d = this.distance(p, x, z);
      const reach = p.kind === 'tree' ? r * 0.65 : r;
      if (d > reach) continue;
      const f = (1 - d / reach) * power * p.blast;
      const t = p.body.translation();
      let dx = t.x - x,
        dz = t.z - z;
      const l = Math.hypot(dx, dz) || 1;
      dx /= l;
      dz /= l;
      if (p.kind === 'tree') this.breakPiece(p, { vx: dx * f * 0.35, vy: 0, vz: dz * f * 0.35, ax: 0, ay: 4, az: 0 });
      else this.breakPiece(p, { vx: dx * f, vy: f * 0.7 + 2, vz: dz * f, ax: 0, ay: 0, az: 0 });
      void y;
    }
  }

  /** Cars driving into things: anything a car reaches at more than its breaking speed comes loose, thrown along. */
  carHits(cars: { x: number; z: number; vx: number; vz: number; speed: number; ram: boolean; collider?: RAPIER.Collider }[]) {
    for (const c of cars) {
      if (c.speed < 5) continue;
      for (const p of this.near(c.x, c.z, 4)) {
        if (p.broken) continue;
        const need = c.ram ? Math.min(p.hitSpeed, 6) : p.hitSpeed;
        if (c.speed < need) continue;
        if (p.out) {
          // a stone on a cliff's lip gives way only when the car actually hits it
          if (!c.collider || !this.touching(c.collider, p.body.collider(0))) continue;
          this.breakPiece(p, { vx: p.out[0] * 3 + c.vx * 0.3, vy: 0.5, vz: p.out[1] * 3 + c.vz * 0.3, ax: 0, ay: 0, az: 0 });
          continue;
        }
        if (this.distance(p, c.x, c.z) > p.reach) continue;
        // only what is in front of the car, not what it brushes past
        const t = p.body.translation();
        if ((t.x - c.x) * c.vx + (t.z - c.z) * c.vz < 0 && p.kind !== 'rail') continue;
        if (p.kind === 'tree') this.breakPiece(p, { vx: c.vx * 0.3, vy: 0, vz: c.vz * 0.3, ax: 0, ay: 4, az: 0 });
        else this.breakPiece(p, { vx: c.vx * 0.85 + (Math.random() - 0.5) * 3, vy: 3 + Math.random() * 3, vz: c.vz * 0.85 + (Math.random() - 0.5) * 3, ax: 0, ay: 0, az: 0 });
      }
    }
  }

  private touching(a: RAPIER.Collider, b: RAPIER.Collider) {
    let hit = false;
    this.world.contactPair(a, b, (m) => {
      if (m.numContacts() > 0) hit = true;
    });
    return hit;
  }

  /** Redraw every loose piece that is still moving. */
  update(clock: number) {
    this.clock = clock;
    for (const p of this.pieces) {
      if (!p.broken || p.body.isSleeping()) continue;
      const t = p.body.translation(),
        r = p.body.rotation();
      // anything that fell off the world is parked out of sight
      if (t.y < -30) {
        p.body.setBodyType(RAPIER.RigidBodyType.Fixed, true);
        p.body.setTranslation({ x: t.x, y: -200, z: t.z }, true);
      }
      this.bm.compose(this.v.set(t.x, t.y, t.z), this.q.set(r.x, r.y, r.z, r.w), this.one);
      this.m.multiplyMatrices(this.bm, p.local);
      for (const mesh of p.meshes) {
        mesh.setMatrixAt(p.index, this.m);
        this.dirty.add(mesh);
      }
    }
    for (const mesh of this.dirty) mesh.instanceMatrix.needsUpdate = true;
    this.dirty.clear();
  }

  /** Put everything back where it stood. */
  reset() {
    for (const p of this.pieces) {
      if (!p.broken) continue;
      p.broken = false;
      for (const c of p.extra) this.world.removeCollider(c, false);
      p.extra = [];
      p.body.setBodyType(RAPIER.RigidBodyType.Fixed, true);
      p.body.setTranslation(p.rest.t, true);
      p.body.setRotation(p.rest.q, true);
      p.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
      p.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
      const t = p.rest.t,
        r = p.rest.q;
      this.bm.compose(this.v.set(t.x, t.y, t.z), this.q.set(r.x, r.y, r.z, r.w), this.one);
      this.m.multiplyMatrices(this.bm, p.local);
      for (const mesh of p.meshes) {
        mesh.setMatrixAt(p.index, this.m);
        mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }

  /** ids of the pieces that are loose now, for a player joining a game already under way */
  brokenIds() {
    return this.pieces.filter((p) => p.broken).map((p) => p.id);
  }
}
