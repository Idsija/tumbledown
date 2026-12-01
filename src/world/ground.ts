// Drawing the ground: the height grid as one mesh, painted in its shader from the field picture (road, grass, rock,
// shore, lake bed). Gentle ground faces straight up for the light, so hills never go dark by their slope alone (only
// shadows shape them); cliffs and cut banks keep their real slope and turn to the shade.

import * as THREE from 'three/webgpu';
import { texture, positionWorld, vec2, mix, smoothstep, abs, color, attribute, float, max, clamp, sin, uniform, time } from 'three/tsl';
import { Terrain, TERRAIN_RES } from './terrain';
import { ToonMaterial } from '../render/lighting';
import { detailTex, DETAIL } from '../render/noise';
import { WATER_LEVEL } from '../track/course';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

export const GROUND = {
  grass: color(0x7da23c),
  grassDeep: color(0x5e8a34),
  meadow: color(0xa8ae4a),
  earth: color(0xcf9d63),
  road: color(0xe2bd86),
  rut: color(0xc99a66),
  rock: color(0xc9a99a),
  rockDark: color(0x9c7f86),
  sand: color(0xead39a),
  bedShallow: color(0x7fc6b4),
  bedDeep: color(0x2f6f86),
};

export const waterLevelU = uniform(WATER_LEVEL);

export function makeFieldTexture(t: Terrain) {
  const n = t.n;
  const data = new Uint16Array(n * n * 4);
  for (let i = 0; i < n * n * 4; i++) data[i] = THREE.DataUtils.toHalfFloat(t.field[i]);
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** UV in the field picture for a world x/z node. */
export function fieldUV(t: Terrain, xz: N) {
  return xz.add(t.half).div(TERRAIN_RES).add(0.5).div(t.n);
}

/** Gradient noise in about -1..1 from the detail picture: channel r or g has 16 cells a tile, a has 40. */
const dn = (xz: N, perMetre: number, ch: 'r' | 'g' | 'a') => {
  const k = perMetre / (ch === 'a' ? DETAIL.a : DETAIL.rg);
  return (texture(detailTex, xz.mul(k)) as N)[ch].mul(2).sub(1);
};
/** distance to the nearest stone at `perMetre` stones a metre, in stone cells */
const stones = (xz: N, perMetre: number) => (texture(detailTex, xz.mul(perMetre / DETAIL.cells)) as N).b.mul(0.5);

/** The land is cut into square pieces so only the pieces in view (or in the sun's shadow box) are drawn. */
const CHUNK = 48;

export function buildGround(t: Terrain, fieldTex: THREE.DataTexture) {
  const n = t.n;
  // the whole grid first, so normals are smooth across the seams between pieces
  const full = new THREE.BufferGeometry();
  const pos = new Float32Array(n * n * 3);
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const k = iz * n + ix;
      pos[k * 3] = ix * TERRAIN_RES - t.half;
      pos[k * 3 + 1] = t.heights[k];
      pos[k * 3 + 2] = iz * TERRAIN_RES - t.half;
    }
  }
  const split = (a: number, b: number, c: number, d: number) => Math.abs(t.heights[a] - t.heights[d]) < Math.abs(t.heights[b] - t.heights[c]);
  const quads = (x0: number, z0: number, x1: number, z1: number, at: (k: number) => number, out: number[]) => {
    for (let iz = z0; iz < z1; iz++) {
      for (let ix = x0; ix < x1; ix++) {
        const a = iz * n + ix,
          b = a + 1,
          c = a + n,
          d = c + 1;
        // split each square along the diagonal that follows the ground better
        if (split(a, b, c, d)) out.push(at(a), at(c), at(d), at(a), at(d), at(b));
        else out.push(at(a), at(c), at(b), at(b), at(c), at(d));
      }
    }
  };
  const all: number[] = [];
  quads(0, 0, n - 1, n - 1, (k) => k, all);
  full.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  full.setIndex(all);
  full.computeVertexNormals();
  // keep the true steepness for the paint, and light gentle ground as if it were flat
  const nrm = full.getAttribute('normal') as THREE.BufferAttribute;
  const steep = new Float32Array(n * n);
  for (let k = 0; k < n * n; k++) {
    const ny = nrm.getY(k);
    steep[k] = 1 - ny;
    const keep = Math.max(0, Math.min(1, (0.92 - ny) / 0.3)); // 0 on gentle ground, 1 on cliffs
    const x = nrm.getX(k) * keep,
      y = 1 - keep + ny * keep,
      z = nrm.getZ(k) * keep;
    const l = Math.hypot(x, y, z);
    nrm.setXYZ(k, x / l, y / l, z / l);
  }

  const mat = new ToonMaterial();
  const wp = positionWorld as N;
  const f = texture(fieldTex, fieldUV(t, wp.xz)) as N;
  const lat = f.g,
    half = f.b,
    grass = f.a,
    h = wp.y;
  const e = abs(lat).sub(half); // metres beyond the road edge
  // one read gives the broad noise and the gravel patches, one each the middle and the fine noise
  const big = texture(detailTex, wp.xz.mul(0.09 / DETAIL.rg)) as N;
  const n1 = big.r.mul(2).sub(1);
  const gravelN = big.a.mul(2).sub(1);
  const n2 = dn(wp.xz, 0.6, 'g');
  const n3 = dn(wp.xz, 2.7, 'r');
  // land: deep green where grass grows thick, a yellower meadow where it thins, bare earth where none grows
  let c: N = mix(GROUND.meadow, GROUND.grassDeep.mul(0.72), smoothstep(0.2, 0.9, grass.add(n1.mul(0.25))));
  c = mix(GROUND.earth, c, smoothstep(0.05, 0.35, grass.add(n2.mul(0.08))));
  // the verge right beside the road: trodden earth
  c = mix(c, GROUND.earth, float(1).sub(smoothstep(0.0, 1.1, e.add(n2.mul(0.35)))).mul(0.85));
  // the road: packed sand with two darker ruts where wheels run, and the odd stone
  const across = abs(lat).div(max(half, 1));
  const ruts = smoothstep(0.16, 0.0, abs(across.sub(0.46)).sub(n3.mul(0.03)));
  let road: N = mix(GROUND.road, GROUND.rut, ruts.mul(0.55).add(n2.mul(0.12)));
  road = mix(road, GROUND.earth, smoothstep(0.82, 1.0, across).mul(0.6));
  // a ragged strip of grass down the crown of the road where wheels don't run, coming and going
  const crown = smoothstep(0.13, 0.02, across.add(n3.mul(0.05))).mul(smoothstep(-0.15, 0.25, n1.add(n2.mul(0.3))));
  road = mix(road, GROUND.meadow.mul(0.92), crown.mul(0.75));
  // darker, damper patches, and loose gravel: pale stones with a shadowed lower edge, thicker away from the ruts
  road = mix(road, GROUND.rut.mul(0.95), smoothstep(0.25, 0.55, n1.mul(0.7).add(n2.mul(0.5))).mul(0.35));
  const gravel = smoothstep(-0.2, 0.4, gravelN).mul(float(1).sub(ruts.mul(0.8)));
  const cellA = stones(wp.xz, 1.5);
  const cellB = stones(wp.xz.add(vec2(0.07 / 1.5, 0.09 / 1.5)), 1.5);
  const some = smoothstep(-0.05, 0.25, n3);
  const stone = smoothstep(0.18, 0.11, cellA).mul(gravel).mul(some);
  const under = smoothstep(0.2, 0.12, cellB).sub(stone).clamp(0, 1).mul(gravel).mul(some);
  road = mix(road, GROUND.rut.mul(0.8), under.mul(0.55));
  road = mix(road, color(0xf6e4c4), stone.mul(0.85));
  road = road.mul(float(1).add(n3.mul(0.05)));
  const onRoad = float(1).sub(smoothstep(-0.18, 0.12, e.add(n2.mul(0.12))));
  c = mix(c, road, onRoad);
  // steep ground is rock, in bands
  const steepN = attribute('steep', 'float') as N;
  const strata = sin(h.mul(2.3).add(n1.mul(3))).mul(0.5).add(0.5);
  const rock = mix(GROUND.rock, GROUND.rockDark, strata.mul(0.5).add(n2.mul(0.2)));
  c = mix(c, rock, smoothstep(0.22, 0.38, steepN.add(n2.mul(0.04))));
  // the shore and the lake bed, seen through the water
  const below = (waterLevelU as N).sub(h);
  c = mix(c, GROUND.sand, smoothstep(-0.9, -0.2, below).mul(float(1).sub(onRoad)));
  const bed = mix(GROUND.bedShallow, GROUND.bedDeep, clamp(below.div(5), 0, 1));
  c = mix(c, bed, smoothstep(0.0, 0.5, below));
  mat.colorNode = c;

  // the pieces: each its own small grid, copied out of the whole
  const group = new THREE.Group();
  group.name = 'ground';
  const cells = n - 1;
  for (let cz = 0; cz < cells; cz += CHUNK) {
    for (let cx = 0; cx < cells; cx += CHUNK) {
      const x1 = Math.min(cells, cx + CHUNK),
        z1 = Math.min(cells, cz + CHUNK);
      const w = x1 - cx + 1;
      const count = w * (z1 - cz + 1);
      const p = new Float32Array(count * 3),
        nn = new Float32Array(count * 3),
        st = new Float32Array(count);
      const local = (k: number) => {
        const ix = k % n,
          iz = Math.floor(k / n);
        return (iz - cz) * w + (ix - cx);
      };
      for (let iz = cz; iz <= z1; iz++)
        for (let ix = cx; ix <= x1; ix++) {
          const k = iz * n + ix,
            j = (iz - cz) * w + (ix - cx);
          p.set(pos.subarray(k * 3, k * 3 + 3), j * 3);
          nn[j * 3] = nrm.getX(k);
          nn[j * 3 + 1] = nrm.getY(k);
          nn[j * 3 + 2] = nrm.getZ(k);
          st[j] = steep[k];
        }
      const idx: number[] = [];
      quads(cx, cz, x1, z1, local, idx);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nn, 3));
      geo.setAttribute('steep', new THREE.BufferAttribute(st, 1));
      geo.setIndex(idx);
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      mesh.castShadow = true;
      group.add(mesh);
    }
  }
  full.dispose();
  return group;
}

/** The lake: a see-through surface over the bed (which the ground paints by depth), clear and green at the
 * edge and deeper blue further out, with white foam where it laps the shore and a few rings of ripples that run
 * along the depth lines toward the bank. */
export function buildWater(t: Terrain, fieldTex: THREE.DataTexture) {
  const geo = new THREE.PlaneGeometry(t.size, t.size, 1, 1);
  geo.rotateX(-Math.PI / 2);
  const mat = new ToonMaterial({ transparent: true, depthWrite: false });
  const wp = positionWorld as N;
  const f = texture(fieldTex, fieldUV(t, wp.xz)) as N;
  const depth = (waterLevelU as N).sub(f.r);
  const n = dn(wp.xz.add(vec2(time.mul(0.05 / 0.18), 0)), 0.18, 'r');
  const n2 = dn(wp.xz.sub(vec2(0, time.mul(0.12 / 0.9))), 0.9, 'g');
  // rings that travel in toward the shore
  const ring = sin(depth.mul(5.5).add(time.mul(1.4)).add(n.mul(5)));
  const rings = smoothstep(0.86, 0.97, ring).mul(smoothstep(1.8, 0.4, depth)).mul(0.85);
  const foam = smoothstep(0.32, 0.05, depth.add(n2.mul(0.08)));
  // glints: two fine patterns drifting across each other; where both peak, a spark
  const g1 = dn(wp.xz.add(vec2(time.mul(0.31), time.mul(0.13))), 2.2, 'a');
  const g2 = dn(wp.xz.mul(1.3).sub(vec2(time.mul(0.17), time.mul(0.37))).add(5.1), 2.2, 'a');
  const glint = smoothstep(0.95, 1.1, g1.add(g2)).mul(smoothstep(0.5, 3, depth)).mul(0.6);
  const white = clamp(foam.add(rings).add(glint), 0, 1);
  const body = mix(color(0x9ff0dd), color(0x3d8fb8), smoothstep(0.3, 5, depth));
  mat.colorNode = mix(body, color(0xffffff), white);
  mat.opacityNode = clamp(mix(float(0.18), float(0.72), smoothstep(0.1, 5.5, depth)).add(white.mul(0.8)), 0, 1).mul(smoothstep(-0.02, 0.06, depth));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = WATER_LEVEL;
  mesh.receiveShadow = true;
  mesh.renderOrder = 2;
  mesh.name = 'water';
  return mesh;
}

export { vec2 };
