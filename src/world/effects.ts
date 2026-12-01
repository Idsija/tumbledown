// What the tyres leave behind: puffs of dust that billow and shrink away, and dark marks on the ground where a tyre
// slides. Both are pools reused round and round, drawn in one batch each.

import * as THREE from 'three/webgpu';
import { attribute, instancedDynamicBufferAttribute, color, mix, instanceIndex, hash, mx_noise_float, positionLocal, smoothstep, normalLocal, clamp } from 'three/tsl';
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
  /** 0 dust, 1 grass bits (green), 2 smoke, 3 fire (turns to smoke as it cools) */
  kind: number;
}

export class Dust {
  readonly mesh: THREE.InstancedMesh;
  private puffs: Puff[] = [];
  private next = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private kinds: THREE.InstancedBufferAttribute;
  private at = new THREE.Vector3();
  private sc = new THREE.Vector3();

  constructor(private max = 520) {
    const geo = new THREE.IcosahedronGeometry(1, 1);
    // per puff: what it is (0 dust, 1 grass) and how much of it is left. As it fades it breaks up into fluffy bits
    // (a cut-out by noise) rather than turning see-through, so it stays a soft opaque puff and needs no sorting.
    this.kinds = new THREE.InstancedBufferAttribute(new Float32Array(max * 2), 2);
    this.kinds.setUsage(THREE.DynamicDrawUsage);
    const mat = new ToonMaterial({ alphaTest: 0.5 });
    const k = instancedDynamicBufferAttribute(this.kinds, 'vec2') as N;
    const seed = (hash(instanceIndex) as N).mul(37);
    const tone = (hash(instanceIndex.add(3)) as N).mul(0.08).add(0.96);
    // pale on top, as if lit through
    const top = smoothstep(-0.2, 0.9, (normalLocal as N).y).mul(0.25);
    const grass = clamp(k.x, 0, 1),
      smoke = clamp(k.x.sub(1), 0, 1),
      fire = clamp(k.x.sub(2), 0, 1);
    const base = mix(mix(mix(color(0xeed3a8), color(0x9cc45a), grass), color(0x9b93a6), smoke), color(0xff9a3a), fire);
    mat.colorNode = base.mul(tone).add(top.mul(0.12)) as N;
    // fire glows, hottest when fresh
    mat.emissiveNode = mix(color(0xff3a08), color(0xffb04a), fire.mul(fire)).mul(fire.mul(1.6)) as N;
    const n = smoothstep(-0.55, 0.55, mx_noise_float((positionLocal as N).mul(2.3).add(seed)) as N);
    mat.opacityNode = k.y.sub(n).add(0.5);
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
      // warm dust drifts up a little; smoke and fire rise
      p.vy = p.vy * drag + (p.kind === 3 ? 4 : p.kind === 2 ? 1.6 : 0.6) * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const t = p.age / p.life;
      // swells quickly, then breaks up as it spreads
      const s = p.size * (0.45 + 0.55 * Math.sqrt(Math.min(1, t * 2.5))) * (1 + t * 1.3);
      const a = 1.05 - Math.pow(t, 0.8) * 1.1;
      if (a <= 0.02) continue;
      this.q.set(0, Math.sin(p.age), 0, Math.cos(p.age));
      this.m.compose(this.at.set(p.x, p.y, p.z), this.q, this.sc.set(s, s * 0.8, s));
      this.mesh.setMatrixAt(n, this.m);
      this.kinds.setXY(n, p.kind === 3 ? 2 + Math.max(0, 1 - t * 2.6) : p.kind, a);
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
    const gap = (prev.x - x) ** 2 + (prev.z - z) ** 2;
    if (gap < 0.35 * 0.35) return;
    // a jump (the car was put back on the road): start a fresh mark rather than draw a streak across the land
    if (gap > 3 * 3) {
      this.last[id] = { x, y, z, lx, lz };
      return;
    }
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
