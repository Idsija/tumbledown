// What a blast leaves: a ball of fire that cools to smoke, clods of earth, and a black scorch on the ground that
// fades over a minute. The scorches are a small pool of discs laid on the slope of the land, drawn in one batch.

import * as THREE from 'three/webgpu';
import { instancedDynamicBufferAttribute, color, mix, positionLocal, smoothstep, texture, instanceIndex, hash, vec2 } from 'three/tsl';
import { ToonMaterial } from '../render/lighting';
import { detailTex } from '../render/noise';
import type { Dust } from './effects';
import type { Terrain } from './terrain';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

/** A blast at (x, y, z) of radius r: fire, smoke and earth. */
export function boomFx(dust: Dust, x: number, y: number, z: number, r: number) {
  const k = r / 7;
  const fire = Math.round(10 + 8 * k);
  for (let i = 0; i < fire; i++) {
    const a = Math.random() * Math.PI * 2,
      u = Math.random();
    const s = (4 + u * 9) * k;
    dust.emit(x + Math.cos(a) * u * 1.2, y + 0.4 + Math.random(), z + Math.sin(a) * u * 1.2, Math.cos(a) * s, 3 + Math.random() * 6 * k, Math.sin(a) * s, 1.5 * k + 0.6, 0.9 + Math.random() * 0.5, 3);
  }
  for (let i = 0; i < 7; i++) {
    const a = Math.random() * Math.PI * 2;
    dust.emit(x + Math.cos(a) * 1.5, y + 1 + Math.random() * 2, z + Math.sin(a) * 1.5, Math.cos(a) * 2.5, 2 + Math.random() * 2, Math.sin(a) * 2.5, 1.2 * k + 0.5, 2.2 + Math.random() * 1.2, 2);
  }
  for (let i = 0; i < 10; i++) {
    const a = Math.random() * Math.PI * 2;
    const s = 5 + Math.random() * 7;
    dust.emit(x + Math.cos(a), y, z + Math.sin(a), Math.cos(a) * s * k, 7 + Math.random() * 6, Math.sin(a) * s * k, 0.55, 1.1, 0);
  }
}

/** A rocket's or shell's trail: a hot puff and a little smoke. */
export function trailFx(dust: Dust, x: number, y: number, z: number, hot: boolean) {
  if (hot) dust.emit(x, y, z, 0, 0.3, 0, 0.32, 0.25, 3);
  if (Math.random() < 0.7) dust.emit(x, y, z, 0, 0.5, 0, 0.42, 1.1, 2);
}

/** Black scorches where things went off. */
export class Scorches {
  readonly mesh: THREE.InstancedMesh;
  private next = 0;
  private born: number[];
  private fade: THREE.InstancedBufferAttribute;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private up = new THREE.Vector3(0, 1, 0);
  private n = new THREE.Vector3();

  constructor(private terrain: Terrain, private max = 24) {
    const geo = new THREE.CircleGeometry(1, 24);
    geo.rotateX(-Math.PI / 2);
    this.fade = new THREE.InstancedBufferAttribute(new Float32Array(max), 1);
    this.fade.setUsage(THREE.DynamicDrawUsage);
    const mat = new ToonMaterial({ alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const p = positionLocal as N;
    const seed = (hash(instanceIndex) as N).mul(9.7);
    // a ragged edge and a darker heart, from the noise picture
    const n = (texture(detailTex, p.xz.mul(0.22).add(vec2(seed, seed.mul(0.7)))) as N).r;
    const r = p.xz.length();
    const f = instancedDynamicBufferAttribute(this.fade, 'float') as N;
    mat.colorNode = mix(color(0x1c1620), color(0x4a3a35), smoothstep(0.2, 1.0, r.add(n.mul(0.3)))) as N;
    mat.opacityNode = smoothstep(1.05, 0.7, r.add(n.mul(0.45))).mul(f).mul(1.4) as N;
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.born = new Array(max).fill(-1e9);
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < max; i++) this.mesh.setMatrixAt(i, this.m);
  }

  add(x: number, z: number, r: number, now: number) {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    const t = this.terrain;
    const e = 1;
    this.n.set(t.heightAt(x - e, z) - t.heightAt(x + e, z), 2 * e, t.heightAt(x, z - e) - t.heightAt(x, z + e)).normalize();
    this.q.setFromUnitVectors(this.up, this.n);
    const s = r * 0.55;
    this.m.compose(new THREE.Vector3(x, t.heightAt(x, z) + 0.06, z), this.q, new THREE.Vector3(s, 1, s));
    this.mesh.setMatrixAt(i, this.m);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.born[i] = now;
  }

  /** fade each scorch over a minute */
  update(now: number) {
    for (let i = 0; i < this.max; i++) this.fade.setX(i, Math.max(0, 1 - (now - this.born[i]) / 60));
    this.fade.needsUpdate = true;
  }

  clear() {
    this.born.fill(-1e9);
  }
}
