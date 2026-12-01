// Grass: a few hundred thousand single blades drawn in one batch on the graphics card. The blades sit on a fixed
// lattice in the world; a square of that lattice follows the camera, so blades never slide as the view moves. Each
// blade reads the ground's height and how much grass grows there from the field picture, sways in rolling gusts
// of wind, and is pressed flat where wheels have run (the trail picture), springing back over a few seconds.

import * as THREE from 'three/webgpu';
import {
  attribute, positionGeometry, uniform, texture, vec2, vec3, float, mix, smoothstep, sin, cos, fract, floor, max, min,
  time, color, length, clamp, abs, varying, modelPosition, hash, step, cameraPosition, instanceIndex, pow,
} from 'three/tsl';
import { ToonMaterial, noiseTex } from '../render/lighting';
import { detailTex, DETAIL } from '../render/noise';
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

/** Grass is drawn in square tiles of this many metres, so tiles out of view cost nothing. */
export const GRASS_TILE = 16;
/** Beyond this distance from the camera (metres) a tile's blades are single triangles instead of five-point blades. */
const FAR_BLADES = 86;

interface Tile {
  i: number;
  j: number;
  midY: number;
  near: THREE.Mesh;
  far: THREE.Mesh;
}

/**
 * The grass. The land around the camera is covered by a square of tiles that moves with the view a whole tile at a
 * time; every tile holds the same jittered lattice of blades, turned and shifted by the tile's own random numbers so
 * no pattern repeats. Tiles the camera can't see are skipped. Far from the camera the blades thin out and grow a
 * little wider, so the grass looks as thick as up close for a fraction of the blades, and far tiles draw each blade
 * as one triangle. Blades thin out one by one as they get further away, so nothing pops.
 */
export class GrassField {
  readonly group = new THREE.Group();
  private tiles: Tile[] = [];
  private readonly K: number;
  private readonly total: number;
  private auto = 1;
  U = {
    bounds: uniform(new THREE.Vector4()),
    /** full density out to here (metres from the camera), then falling with the square of distance */
    near: uniform(62),
    /** never thinner than this share */
    floor: uniform(0.28),
    auto: uniform(1),
  };

  constructor(
    private terrain: Terrain,
    fieldTex: THREE.DataTexture,
    trail: Trail,
  ) {
    this.group.name = 'grass';
    const T = GRASS_TILE;
    const perM2 = QUALITY.grassBlades / QUALITY.grassSize ** 2;
    const side = Math.ceil(Math.sqrt(perM2 * T * T));
    this.total = side * side;
    this.K = Math.ceil(QUALITY.grassSize / T) + 1;

    // blades on a jittered lattice so they cover the ground evenly; .zw are two random numbers per blade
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
    // shuffled, so drawing only the first part of the list still covers the whole tile evenly, just thinner
    for (let i = side * side - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      for (let c = 0; c < 4; c++) {
        const t = seed[i * 4 + c];
        seed[i * 4 + c] = seed[j * 4 + c];
        seed[j * 4 + c] = t;
      }
    }
    const seedAttr = new THREE.InstancedBufferAttribute(seed, 4);
    // a near blade: five points, tapering to a tip; a far blade: one triangle
    const shape = (P: number[], idx: number[]) => ({
      position: new THREE.BufferAttribute(new Float32Array(P), 3),
      normal: new THREE.BufferAttribute(new Float32Array((P.length / 3) * 3).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3),
      index: new THREE.BufferAttribute(new Uint16Array(idx), 1),
    });
    const nearShape = shape([-0.5, 0, 0, 0.5, 0, 0, -0.32, 0.5, 0, 0.32, 0.5, 0, 0, 1, 0], [0, 1, 2, 2, 1, 3, 2, 3, 4]);
    const farShape = shape([-0.62, 0, 0, 0.62, 0, 0, 0, 1, 0], [0, 1, 2]);
    const geoFor = (s: typeof nearShape) => {
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', s.position);
      g.setAttribute('normal', s.normal);
      g.setIndex(s.index);
      g.setAttribute('seed', seedAttr);
      g.instanceCount = this.total;
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(T / 2, 0, T / 2), T);
      return g;
    };
    const mat = this.material(fieldTex, trail);
    for (let k = 0; k < this.K * this.K; k++) {
      const near = new THREE.Mesh(geoFor(nearShape), mat);
      const far = new THREE.Mesh(geoFor(farShape), mat);
      for (const m of [near, far]) {
        m.receiveShadow = true;
        m.castShadow = false;
        // drawn before the ground, so the ground isn't painted where grass covers it
        m.renderOrder = -1;
        this.group.add(m);
      }
      this.tiles.push({ i: 1e9, j: 1e9, midY: 0, near, far });
    }
  }

  private material(fieldTex: THREE.DataTexture, trail: Trail) {
    const T = GRASS_TILE;
    const terrain = this.terrain;
    const sd = attribute('seed', 'vec4') as N;
    // this tile's corner in the world, and its own random numbers
    const origin = (modelPosition as N).xz;
    const ti = floor(origin.div(T).add(0.5)).add(1000) as N;
    const th = ti.x.mul(2003).add(ti.y).mul(3);
    const hA = hash(th) as N,
      hB = hash(th.add(1)) as N,
      hC = hash(th.add(2)) as N;
    // the lattice shifted round the tile and turned or mirrored, so neighbouring tiles don't match
    let u: N = fract(sd.xy.add(vec2(hA, hB)));
    u = mix(u, u.yx, step(0.5, hC));
    u = vec2(mix(u.x, u.x.oneMinus(), step(0.5, fract(hC.mul(2)))), mix(u.y, u.y.oneMinus(), step(0.5, fract(hC.mul(4)))));
    const local2 = u.mul(T);
    const base2 = origin.add(local2);
    const f = texture(fieldTex, fieldUV(terrain, base2)) as N;
    const groundY = f.r;
    const amount = f.a;
    // thin out toward the edge of the square of tiles so nothing pops in
    const B = this.U.bounds as N;
    const edge = min(min(base2.x.sub(B.x), B.z.sub(base2.x)), min(base2.y.sub(B.y), B.w.sub(base2.y)));
    const fade = smoothstep(0, 8, edge);
    // fewer blades further away: each blade has a rank, and only ranks under the density at its distance stand
    const dist = length((cameraPosition as N).sub(vec3(base2.x, groundY, base2.y)));
    const nd = (this.U.near as N).div(dist);
    const dens = clamp(nd.mul(nd), this.U.floor, 1).mul(this.U.auto);
    const rank = float(instanceIndex).div(this.total);
    const keep = clamp(dens.sub(rank).div(0.05), 0, 1);
    const widen = pow(max(dens, 0.2), -0.4);
    const tr = texture(trail.tex, base2.div(TRAIL_SPAN)).r as N;
    const pressed = clamp(tr, 0, 1);
    const rand = fract(sd.z.add(hA.mul(7.31))),
      rand2 = fract(sd.w.add(hB.mul(3.17)));
    const h = float(GRASS.height)
      .mul(smoothstep(0.08, 0.55, amount))
      .mul(rand.mul(0.8).add(0.6))
      .mul(fade)
      .mul(keep)
      .mul(float(1).sub(pressed.mul(0.72)));
    const ang = rand2.mul(Math.PI * 2);
    const ca = cos(ang),
      sa = sin(ang);
    const g = positionGeometry as N;
    const across = g.x.mul(GRASS.width).mul(rand2.mul(0.5).add(0.75)).mul(widen).mul(keep);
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
    // the mesh sits at the tile's corner, so the blade is placed relative to it
    const pos = vec3(local2.x.add(ca.mul(across)).add(bx), groundY.add(y.mul(h)).sub(lean.mul(bendAmt).mul(0.35)), local2.y.add(sa.mul(across)).add(bz));

    const mat = new ToonMaterial({ side: THREE.DoubleSide });
    mat.positionNode = pos;
    // a blade is dark at its foot and pale at its tip; drier and yellower where it grows thin, a few lighter clumps
    // worked out once per blade corner, not once per pixel
    const clump = varying(smoothstep(0.25, 0.75, (texture(noiseTex, base2.mul(0.03)) as N).r)) as N;
    const amountV = varying(amount) as N;
    const randV = varying(rand) as N;
    const tip = mix(GRASS.tip, GRASS.dry, smoothstep(0.55, 0.15, amountV).add(clump.mul(0.25)));
    let col: N = mix(GRASS.base, GRASS.mid, smoothstep(0.0, 0.55, y));
    col = mix(col, tip, smoothstep(0.45, 1.0, y).mul(randV.mul(0.4).add(0.6)));
    col = col.mul(float(0.88).add(clump.mul(0.24)));
    mat.colorNode = col;
    return mat;
  }

  /** Move the square of tiles to sit around `center` (x, z), and pick each tile's blades for its distance. */
  update(camera: THREE.Camera, center: THREE.Vector2) {
    const T = GRASS_TILE,
      K = this.K;
    const ix0 = Math.round(center.x / T - K / 2),
      iz0 = Math.round(center.y / T - K / 2);
    (this.U.bounds.value as THREE.Vector4).set(ix0 * T, iz0 * T, (ix0 + K) * T, (iz0 + K) * T);
    const cam = camera.position;
    const near = this.U.near.value as number,
      floorD = this.U.floor.value as number;
    for (let k = 0; k < K * K; k++) {
      const t = this.tiles[k];
      const i = ix0 + (k % K),
        j = iz0 + Math.floor(k / K);
      const x0 = i * T,
        z0 = j * T;
      if (t.i !== i || t.j !== j) {
        t.i = i;
        t.j = j;
        let lo = Infinity,
          hi = -Infinity;
        for (let a = 0; a <= 4; a++)
          for (let b = 0; b <= 4; b++) {
            const y = this.terrain.heightAt(x0 + (a / 4) * T, z0 + (b / 4) * T);
            lo = Math.min(lo, y);
            hi = Math.max(hi, y);
          }
        t.midY = (lo + hi) / 2;
        for (const m of [t.near, t.far]) {
          m.position.set(x0, 0, z0);
          const s = m.geometry.boundingSphere!;
          s.center.set(T / 2, t.midY + 0.4, T / 2);
          s.radius = T * 0.7072 + (hi - lo) / 2 + 1.2;
        }
      }
      // the nearest point of the tile sets how many blades it needs; its middle sets the blade shape
      const dx = Math.max(x0 - cam.x, 0, cam.x - (x0 + T)),
        dz = Math.max(z0 - cam.z, 0, cam.z - (z0 + T));
      const d = Math.hypot(dx, cam.y - t.midY, dz);
      const dens = Math.min(1, Math.max(floorD, (near / d) ** 2)) * this.auto;
      const count = Math.max(1, Math.min(this.total, Math.ceil(this.total * (dens + 0.01))));
      const dm = Math.hypot(x0 + T / 2 - cam.x, cam.y - t.midY, z0 + T / 2 - cam.z);
      const far = dm > FAR_BLADES;
      t.near.visible = !far;
      t.far.visible = far;
      ((far ? t.far : t.near).geometry as THREE.InstancedBufferGeometry).instanceCount = count;
    }
  }

  /** draw this share of the blades, 0..1 (Auto quality turns it down on a slow device) */
  setDensity(f: number) {
    this.auto = Math.min(1, Math.max(0.05, f));
    this.U.auto.value = this.auto;
  }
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
  const patch = (texture(detailTex, base2.mul(0.07 / DETAIL.a).add(vec2(0.31, 0.17))) as N).a;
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
