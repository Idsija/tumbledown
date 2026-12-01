// Grass: a few hundred thousand single blades drawn in one batch on the graphics card. The blades sit on a fixed
// lattice in the world; a square of that lattice follows the camera, so blades never slide as the view moves. Each
// blade reads the ground's height and how much grass grows there from the field picture, sways in rolling gusts
// of wind, and is pressed flat where wheels have run (the trail picture), springing back over a few seconds.

import * as THREE from 'three/webgpu';
import {
  attribute, positionGeometry, uniform, texture, vec2, vec3, float, mix, smoothstep, sin, cos, fract, floor, max,
  mx_noise_float, time, color, length, clamp, abs, varying,
} from 'three/tsl';
import { ToonMaterial, noiseTex } from '../render/lighting';
import type { Terrain } from './terrain';
import { fieldUV } from './ground';
import { QUALITY } from '../config';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

export const WIND = {
  /** direction the gusts travel, x/z, and how fast, m/s */
  dir: uniform(new THREE.Vector2(0.8, 0.6)),
  speed: uniform(5.5),
  strength: uniform(1),
};

/** Where wheels have pressed the grass, wrapping around the world every TRAIL_SPAN metres. */
export const TRAIL_RES = 256;
export const TRAIL_CELL = 0.5;
export const TRAIL_SPAN = TRAIL_RES * TRAIL_CELL;

export class Trail {
  readonly data = new Float32Array(TRAIL_RES * TRAIL_RES);
  readonly tex: THREE.DataTexture;
  private half: Uint16Array;
  private dirty = false;
  constructor() {
    this.half = new Uint16Array(TRAIL_RES * TRAIL_RES);
    this.tex = new THREE.DataTexture(this.half, TRAIL_RES, TRAIL_RES, THREE.RedFormat, THREE.HalfFloatType);
    this.tex.wrapS = this.tex.wrapT = THREE.RepeatWrapping;
    this.tex.magFilter = this.tex.minFilter = THREE.LinearFilter;
    this.tex.needsUpdate = true;
  }
  /** Press the grass flat in a small disc (radius in metres). */
  stamp(x: number, z: number, r: number, amount = 1) {
    const cx = x / TRAIL_CELL,
      cz = z / TRAIL_CELL,
      rr = r / TRAIL_CELL;
    const R = Math.ceil(rr);
    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) {
        const ix = Math.floor(cx) + dx,
          iz = Math.floor(cz) + dz;
        const d = Math.hypot(ix + 0.5 - cx, iz + 0.5 - cz) / rr;
        if (d > 1) continue;
        const k = (((iz % TRAIL_RES) + TRAIL_RES) % TRAIL_RES) * TRAIL_RES + (((ix % TRAIL_RES) + TRAIL_RES) % TRAIL_RES);
        this.data[k] = Math.min(1, Math.max(this.data[k], amount * (1 - d * d)));
      }
    }
    this.dirty = true;
  }
  /** Let the grass spring back a little. */
  update(dt: number) {
    const k = Math.exp(-dt / 2.8);
    let any = this.dirty;
    for (let i = 0; i < this.data.length; i++) {
      const v = this.data[i];
      if (v > 0.002) {
        this.data[i] = v * k;
        any = true;
      } else if (v !== 0) {
        this.data[i] = 0;
        any = true;
      }
    }
    if (any) {
      for (let i = 0; i < this.data.length; i++) this.half[i] = THREE.DataUtils.toHalfFloat(this.data[i]);
      this.tex.needsUpdate = true;
    }
    this.dirty = false;
  }
}

/** How tall the grass stands, metres, before the field's amount and each blade's own size. */
export const GRASS = {
  height: 0.85,
  width: 0.16,
  base: color(0x2f5d2c),
  mid: color(0x5f9437),
  tip: color(0xd7d45b),
  dry: color(0xc9b25a),
};

export function buildGrass(terrain: Terrain, fieldTex: THREE.DataTexture, trail: Trail, center: THREE.Vector2) {
  const count = QUALITY.grassBlades;
  const size = QUALITY.grassSize;

  // one blade: five points, tapering to a tip
  const blade = new THREE.InstancedBufferGeometry();
  const P = new Float32Array([-0.5, 0, 0, 0.5, 0, 0, -0.32, 0.5, 0, 0.32, 0.5, 0, 0, 1, 0]);
  blade.setAttribute('position', new THREE.BufferAttribute(P, 3));
  blade.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
  blade.setIndex([0, 1, 2, 2, 1, 3, 2, 3, 4]);
  // blades on a jittered lattice so they cover the ground evenly; .zw are two random numbers per blade
  const side = Math.ceil(Math.sqrt(count));
  const seed = new Float32Array(side * side * 4);
  let r = 1234567;
  const rnd = () => ((r = (r * 16807) % 2147483647) - 1) / 2147483646;
  for (let j = 0; j < side; j++)
    for (let i = 0; i < side; i++) {
      const k = (j * side + i) * 4;
      seed[k] = (i + rnd()) / side;
      seed[k + 1] = (j + rnd()) / side;
      seed[k + 2] = rnd();
      seed[k + 3] = rnd();
    }
  // shuffled, so drawing only the first part of the list (to save time on a slow device) still covers the whole
  // square evenly, just thinner
  for (let i = side * side - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    for (let c = 0; c < 4; c++) {
      const t = seed[i * 4 + c];
      seed[i * 4 + c] = seed[j * 4 + c];
      seed[j * 4 + c] = t;
    }
  }
  blade.setAttribute('seed', new THREE.InstancedBufferAttribute(seed, 4));
  blade.instanceCount = side * side;
  const total = side * side;
  blade.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

  const C = uniform(center) as N;
  const S = float(size);
  const sd = attribute('seed', 'vec4') as N;
  // this blade's lattice point nearest the middle of the square
  const lattice = sd.xy.mul(S);
  const base2 = lattice.add(S.mul(floor(C.sub(lattice).div(S).add(0.5))));
  const f = texture(fieldTex, fieldUV(terrain, base2)) as N;
  const groundY = f.r;
  const amount = f.a;
  // thin out toward the edge of the square so nothing pops in
  const edge = max(abs(base2.x.sub(C.x)), abs(base2.y.sub(C.y)));
  const fade = smoothstep(S.mul(0.5), S.mul(0.5).sub(10), edge);
  const tr = texture(trail.tex, base2.div(TRAIL_SPAN)).r as N;
  const pressed = clamp(tr, 0, 1);
  const rand = sd.z,
    rand2 = sd.w;
  const h = float(GRASS.height)
    .mul(smoothstep(0.08, 0.55, amount))
    .mul(rand.mul(0.8).add(0.6))
    .mul(fade)
    .mul(float(1).sub(pressed.mul(0.72)));
  const ang = rand2.mul(Math.PI * 2);
  const ca = cos(ang),
    sa = sin(ang);
  const g = positionGeometry as N;
  const across = g.x.mul(GRASS.width).mul(rand2.mul(0.5).add(0.75));
  const y = g.y;
  // gusts: a slow noise field travelling with the wind, plus a quick flutter per blade
  const wd = (WIND.dir as N).normalize();
  const gp = base2.mul(0.045).sub(wd.mul(time.mul(WIND.speed).mul(0.045)));
  const gust = smoothstep(0.28, 0.72, (texture(noiseTex, gp.mul(0.25)) as N).r);
  const flutter = sin(time.mul(3.1).add(rand.mul(40))).mul(0.12);
  const bendAmt = gust.mul(gust).mul(0.95).add(0.12).add(flutter).mul(WIND.strength);
  // pressed blades lean over along the direction they were pushed (any direction will do from up here)
  const lean = y.mul(y).mul(h);
  const bx = wd.x.mul(bendAmt).add(ca.mul(pressed).mul(0.9)).mul(lean);
  const bz = wd.y.mul(bendAmt).add(sa.mul(pressed).mul(0.9)).mul(lean);
  const pos = vec3(base2.x.add(ca.mul(across)).add(bx), groundY.add(y.mul(h)).sub(lean.mul(bendAmt).mul(0.35)), base2.y.add(sa.mul(across)).add(bz));

  const mat = new ToonMaterial({ side: THREE.DoubleSide });
  mat.positionNode = pos;
  // a blade is dark at its foot and pale at its tip; drier and yellower where it grows thin, a few lighter clumps
  // worked out once per blade corner, not once per pixel
  const clump = varying(smoothstep(0.25, 0.75, (texture(noiseTex, base2.mul(0.03)) as N).r)) as N;
  const amountV = varying(amount) as N;
  const tip = mix(GRASS.tip, GRASS.dry, smoothstep(0.55, 0.15, amountV).add(clump.mul(0.25)));
  const yv = y;
  let col: N = mix(GRASS.base, GRASS.mid, smoothstep(0.0, 0.55, yv));
  col = mix(col, tip, smoothstep(0.45, 1.0, yv).mul(rand.mul(0.4).add(0.6)));
  col = col.mul(float(0.88).add(clump.mul(0.24)));
  mat.colorNode = col;
  const mesh = new THREE.Mesh(blade, mat);
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.name = 'grass';
  void fract;
  /** draw this share of the blades, 0..1 */
  mesh.userData.setDensity = (f: number) => {
    blade.instanceCount = Math.max(1, Math.round(total * Math.min(1, Math.max(0, f))));
  };
  return mesh;
}

/** Flowers in patches among the grass: little flat stars on stems, same lattice-that-follows-the-camera trick. */
export function buildFlowers(terrain: Terrain, fieldTex: THREE.DataTexture, trail: Trail, center: THREE.Vector2) {
  const count = QUALITY.flowers;
  const size = Math.min(QUALITY.grassSize, 90);
  const geo = new THREE.InstancedBufferGeometry();
  // a six-petal star: a centre and twelve rim points, petals reach out, notches between them
  const pos: number[] = [0, 0, 0];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const r = i % 2 === 0 ? 1 : 0.42;
    pos.push(Math.cos(a) * r, 0, Math.sin(a) * r);
  }
  const idx: number[] = [];
  for (let i = 0; i < 12; i++) idx.push(0, 1 + ((i + 1) % 12), 1 + i);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(13 * 3).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geo.setIndex(idx);
  const seed = new Float32Array(count * 4);
  let r = 7654321;
  const rnd = () => ((r = (r * 16807) % 2147483647) - 1) / 2147483646;
  for (let i = 0; i < count; i++) {
    seed[i * 4] = rnd();
    seed[i * 4 + 1] = rnd();
    seed[i * 4 + 2] = rnd();
    seed[i * 4 + 3] = rnd();
  }
  geo.setAttribute('seed', new THREE.InstancedBufferAttribute(seed, 4));
  geo.instanceCount = count;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

  const C = uniform(center) as N;
  const S = float(size);
  const sd = attribute('seed', 'vec4') as N;
  const lattice = sd.xy.mul(S);
  const base2 = lattice.add(S.mul(floor(C.sub(lattice).div(S).add(0.5))));
  const f = texture(fieldTex, fieldUV(terrain, base2)) as N;
  // flowers grow in patches where the grass is good
  const patch = (mx_noise_float(base2.mul(0.07).add(vec2(13.1, 7.7))) as N).mul(0.5).add(0.5);
  const edge = max(abs(base2.x.sub(C.x)), abs(base2.y.sub(C.y)));
  const fade = smoothstep(S.mul(0.5), S.mul(0.5).sub(8), edge);
  const tr = clamp(texture(trail.tex, base2.div(TRAIL_SPAN)).r as N, 0, 1);
  const grow = smoothstep(0.45, 0.8, f.a).mul(smoothstep(0.45, 0.62, patch)).mul(fade);
  const sz = sd.z.mul(0.12).add(0.17).mul(grow);
  const stem = sd.w.mul(0.35).add(0.45).mul(float(1).sub(tr.mul(0.8)));
  const g = positionGeometry as N;
  const wd = (WIND.dir as N).normalize();
  const gp = base2.mul(0.045).sub(wd.mul(time.mul(WIND.speed).mul(0.045)));
  const gust = smoothstep(0.28, 0.72, (texture(noiseTex, gp.mul(0.25)) as N).r);
  const sway = gust.mul(0.25).add(sin(time.mul(2.3).add(sd.z.mul(30))).mul(0.04)).mul(WIND.strength);
  const p = vec3(base2.x.add(g.x.mul(sz)).add(wd.x.mul(sway)), f.r.add(stem), base2.y.add(g.z.mul(sz)).add(wd.y.mul(sway)));
  const mat = new ToonMaterial({ side: THREE.DoubleSide });
  mat.positionNode = p;
  // colours by kind: mostly white and yellow, some pink and violet, the odd red poppy; a warm eye in the middle
  const k = sd.w;
  let petal: N = mix(color(0xfff8ec), color(0xffd84a), smoothstep(0.3, 0.31, k));
  petal = mix(petal, color(0xff8fb4), smoothstep(0.62, 0.63, k));
  petal = mix(petal, color(0xa98bff), smoothstep(0.8, 0.81, k));
  petal = mix(petal, color(0xf4472f), smoothstep(0.93, 0.94, k));
  const rr = length((positionGeometry as N).xz);
  mat.colorNode = mix(color(0xf2a81d), petal, smoothstep(0.18, 0.3, rr));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.name = 'flowers';
  mesh.userData.setDensity = (f: number) => {
    geo.instanceCount = Math.max(1, Math.round(count * Math.min(1, Math.max(0, f))));
  };
  return mesh;
}
