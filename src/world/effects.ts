// What the tyres leave behind: puffs of dust that billow and shrink away, and dark marks on the ground where a tyre
// slides. Both are pools reused round and round, drawn in one batch each.

import * as THREE from 'three/webgpu';
import { attribute, color, mix, instanceIndex, hash } from 'three/tsl';
import { ToonMaterial } from '../render/lighting';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

interface Puff {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size: number;
  /** 0 dust, 1 grass bits (green) */
  kind: number;
}

export class Dust {
  readonly mesh: THREE.InstancedMesh;
  private puffs: Puff[] = [];
  private next = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private kinds: THREE.InstancedBufferAttribute;

  constructor(private max = 360) {
    const geo = new THREE.IcosahedronGeometry(1, 1);
    // per puff: what it is (0 dust, 1 grass) and how much of it is left (fades out at the end of its life)
    this.kinds = new THREE.InstancedBufferAttribute(new Float32Array(max * 2), 2);
    this.kinds.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('kind', this.kinds);
    const mat = new ToonMaterial({ transparent: true, depthWrite: false });
    const k = attribute('kind', 'vec2') as N;
    const tone = (hash(instanceIndex) as N).mul(0.1).add(0.95);
    mat.colorNode = mix(color(0xf6e2c0), color(0x9cc45a), k.x).mul(tone) as N;
    mat.opacityNode = k.y;
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = true;
    this.mesh.count = 0;
    for (let i = 0; i < max; i++) this.puffs.push({ x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, age: 1, life: 1, size: 0, kind: 0 });
  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number, kind = 0) {
    const p = this.puffs[this.next];
    this.next = (this.next + 1) % this.max;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx + (Math.random() - 0.5) * 1.6;
    p.vy = vy + Math.random() * 1.2;
    p.vz = vz + (Math.random() - 0.5) * 1.6;
    p.age = 0;
    p.life = life * (0.8 + Math.random() * 0.4);
    p.size = size * (0.7 + Math.random() * 0.6);
    p.kind = kind;
  }

  update(dt: number) {
    let n = 0;
    const drag = Math.exp(-2.2 * dt);
    for (const p of this.puffs) {
      if (p.age >= p.life) continue;
      p.age += dt;
      p.vx *= drag;
      p.vz *= drag;
      p.vy = p.vy * drag + 0.6 * dt; // warm dust drifts up a little
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const t = p.age / p.life;
      // swells quickly, then thins and fades as it spreads
      const s = p.size * (0.35 + 0.65 * Math.sqrt(Math.min(1, t * 2.5))) * (1 + t * 0.6);
      const a = 0.9 * (1 - t) * (1 - t);
      if (a <= 0.01) continue;
      this.q.set(0, Math.sin(p.age), 0, Math.cos(p.age));
      this.m.compose(new THREE.Vector3(p.x, p.y, p.z), this.q, new THREE.Vector3(s, s * 0.8, s));
      this.mesh.setMatrixAt(n, this.m);
      this.kinds.setXY(n, p.kind, a);
      n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.kinds.needsUpdate = true;
  }
}

/** Tyre marks: a ribbon per wheel, laid as quads into one ring of geometry; old marks fade as they're overwritten. */
export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array;
  private fade: Float32Array;
  private posAttr: THREE.BufferAttribute;
  private fadeAttr: THREE.BufferAttribute;
  private next = 0;
  private last: ({ x: number; y: number; z: number; lx: number; lz: number } | null)[] = [];

  constructor(private quads = 3000) {
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(quads * 4 * 3);
    this.fade = new Float32Array(quads * 4);
    const idx = new Uint32Array(quads * 6);
    for (let i = 0; i < quads; i++) {
      idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
    }
    this.posAttr = new THREE.BufferAttribute(this.pos, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.fadeAttr = new THREE.BufferAttribute(this.fade, 1);
    this.fadeAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('fade', this.fadeAttr);
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(quads * 4 * 3).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    const mat = new ToonMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    mat.colorNode = color(0x7a5a46) as N;
    mat.opacityNode = (attribute('fade', 'float') as N).mul(0.55);
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 1;
  }

  /** Mark under wheel `id` at (x, y, z), travelling along (dx, dz), with strength 0..1 (0 lifts the tyre). */
  add(id: number, x: number, y: number, z: number, dx: number, dz: number, strength: number, width = 0.34) {
    const prev = this.last[id];
    if (strength <= 0.05) {
      this.last[id] = null;
      return;
    }
    const l = Math.hypot(dx, dz) || 1;
    const lx = (-dz / l) * width * 0.5,
      lz = (dx / l) * width * 0.5;
    if (!prev) {
      this.last[id] = { x, y, z, lx, lz };
      return;
    }
    if ((prev.x - x) ** 2 + (prev.z - z) ** 2 < 0.35 * 0.35) return;
    const q = this.next;
    this.next = (this.next + 1) % this.quads;
    const o = q * 12;
    const yy = 0.03;
    this.pos.set([prev.x - prev.lx, prev.y + yy, prev.z - prev.lz, prev.x + prev.lx, prev.y + yy, prev.z + prev.lz, x - lx, y + yy, z - lz, x + lx, y + yy, z + lz], o);
    this.fade.set([strength, strength, strength, strength], q * 4);
    // the oldest marks fade out ahead of being overwritten
    for (let k = 1; k <= 3; k++) {
      const j = ((q + Math.floor(this.quads * 0.2 * k)) % this.quads) * 4;
      for (let m = 0; m < 4; m++) this.fade[j + m] *= 0.85;
    }
    this.posAttr.needsUpdate = true;
    this.fadeAttr.needsUpdate = true;
    this.last[id] = { x, y, z, lx, lz };
  }
}
