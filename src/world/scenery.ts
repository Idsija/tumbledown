// Trees, bushes and rocks. Crowns are clouds of small leaf cards whose light is worked out as if the crown were one
// round ball (each card's normal leans toward the crown's middle), so a tree reads as a soft lit mass with a ragged
// edge; each kind of tree has two colours and turns from one to the other toward the sun. Everything is drawn in a
// few instanced batches. Trunks and rocks are solid to the cars.

import * as THREE from 'three/webgpu';
import {
  attribute, color, mix, smoothstep, normalWorld, texture, uv, positionLocal, time, sin, vec3, vec2, float, instanceIndex,
  hash, positionWorld, varying,
} from 'three/tsl';
import { ToonMaterial } from '../render/lighting';
import { detailTex, DETAIL } from '../render/noise';
import { QUALITY } from '../config';
import type { Terrain } from './terrain';
import type { Track } from '../track/track';
import { WATER_LEVEL, fbm, lakeAmount } from '../track/course';
import { RAPIER, GROUP, groups } from '../physics';
import type { Breakables } from './breakables';
import { WIND } from './grass';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

let seed = 98765;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

/** Gradient noise of a world position (about -1..1), worked out at the corners and passed to the pixels. */
function cornerNoise(perMetre: number): N {
  const p = positionWorld as N;
  const k = perMetre / DETAIL.rg;
  // height leans the pattern so it changes up a tree as well as across
  const n = (texture(detailTex, vec2(p.x.add(p.y.mul(0.7)), p.z.sub(p.y.mul(0.4))).mul(k)) as N).g.mul(2).sub(1);
  return varying(n);
}

/** Things are batched by area of this many metres, so an area out of view (and out of the sun's shadow box) is
 * skipped as a whole. */
const AREA = 96;
function byArea<T extends { x: number; z: number }>(list: T[]): T[][] {
  const m = new Map<string, T[]>();
  for (const p of list) {
    const k = `${Math.floor(p.x / AREA)},${Math.floor(p.z / AREA)}`;
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(p);
  }
  return [...m.values()];
}

/** A soft clump of leaves on a transparent card, drawn once at start. */
function leafTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  // a rough round clump of overlapping leaf shapes
  for (let i = 0; i < 34; i++) {
    const a = rnd() * Math.PI * 2,
      r = Math.sqrt(rnd()) * 42;
    const x = 64 + Math.cos(a) * r,
      y = 64 + Math.sin(a) * r;
    g.save();
    g.translate(x, y);
    g.rotate(rnd() * Math.PI * 2);
    g.beginPath();
    g.ellipse(0, 0, 7 + rnd() * 7, 4 + rnd() * 4, 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  // no mipmaps: averaged-down alpha would fail the cut-out test and far crowns would dissolve into specks
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  return tex;
}

/** A crown: `cards` leaf cards scattered through an egg shape, with normals leaning toward its middle. */
function crownGeometry(cards: number, rx: number, ry: number, cardSize: number) {
  const pos: number[] = [],
    nrm: number[] = [],
    uvs: number[] = [],
    idx: number[] = [];
  const tmp = new THREE.Vector3(),
    n = new THREE.Vector3(),
    q = new THREE.Quaternion(),
    e = new THREE.Euler();
  for (let i = 0; i < cards; i++) {
    // a point in the egg, pushed toward the surface
    let x, y, z;
    do {
      x = rnd() * 2 - 1;
      y = rnd() * 2 - 1;
      z = rnd() * 2 - 1;
    } while (x * x + y * y + z * z > 1);
    const l = Math.hypot(x, y, z) || 1;
    const push = 0.55 + 0.45 * Math.pow(l, 0.3);
    const cx = (x / l) * push * rx,
      cy = (y / l) * push * ry,
      cz = (z / l) * push * rx;
    e.set(rnd() * Math.PI * 2, rnd() * Math.PI * 2, rnd() * Math.PI * 2);
    q.setFromEuler(e);
    const s = cardSize * (0.75 + rnd() * 0.5);
    const base = pos.length / 3;
    const corners = [
      [-0.5, -0.5],
      [0.5, -0.5],
      [0.5, 0.5],
      [-0.5, 0.5],
    ];
    const outward = n.set(cx / rx, cy / ry, cz / rx).normalize();
    for (const [u, v] of corners) {
      tmp.set(u * s, v * s, 0).applyQuaternion(q);
      pos.push(cx + tmp.x, cy + tmp.y, cz + tmp.z);
      // 85% toward the crown's middle-out direction
      const cn = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
      if (cn.dot(outward) < 0) cn.negate();
      const m = cn.multiplyScalar(0.15).add(outward.clone().multiplyScalar(0.85)).normalize();
      nrm.push(m.x, m.y, m.z);
      uvs.push(u + 0.5, v + 0.5);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  return g;
}

/** The solid heart of a crown: a lumpy egg a little smaller than the leaves, so the gaps between cards show more
 * crown instead of the ground through it. */
function coreGeometry(rx: number, ry: number) {
  const g = new THREE.IcosahedronGeometry(1, 1);
  const p = g.getAttribute('position'),
    n = g.getAttribute('normal');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      y = p.getY(i),
      z = p.getZ(i);
    const k = 0.88 + 0.12 * Math.sin(x * 4.1 + z * 2.3) * Math.cos(y * 3.7 - x * 1.3);
    p.setXYZ(i, x * rx * k, y * ry * k, z * rx * k);
    // light it as a smooth egg, not by its facets
    const l = Math.hypot(x / rx, y / ry, z / rx);
    n.setXYZ(i, x / rx / l, y / ry / l, z / rx / l);
  }
  return g;
}

interface Kind {
  name: string;
  /** shade-side and sun-side colours */
  a: number;
  b: number;
  trunk: number;
  /** crown radius (across, up), trunk height, all metres at scale 1 */
  rx: number;
  ry: number;
  trunkH: number;
  /** a conifer: a stack of cones instead of a leafy crown */
  pine?: boolean;
}

const KINDS: Kind[] = [
  { name: 'oak', a: 0x4f8a2c, b: 0xa9c94a, trunk: 0x7a5a4a, rx: 3.4, ry: 2.8, trunkH: 2.6 },
  { name: 'lime', a: 0x7fa431, b: 0xd5dc5a, trunk: 0x8a6a56, rx: 2.6, ry: 2.4, trunkH: 2.2 },
  { name: 'maple', a: 0xd2512c, b: 0xf6a640, trunk: 0x6e4c42, rx: 2.8, ry: 2.5, trunkH: 2.4 },
  { name: 'blossom', a: 0xe0708f, b: 0xfbc3cf, trunk: 0x6e4c42, rx: 2.4, ry: 2.1, trunkH: 2.0 },
  { name: 'pine', a: 0x245e4c, b: 0x5d9a62, trunk: 0x6a4a40, rx: 2.2, ry: 5.5, trunkH: 1.4, pine: true },
];

export interface Placed {
  x: number;
  y: number;
  z: number;
  s: number;
  rot: number;
  kind: number;
}

/** Places trees where they belong: thick in the woods on the rise and along the far shore, scattered in the meadow,
 * never on or right beside the road, never in the water. */
export type Clearing = { x: number; z: number; r: number };
const inClearing = (cl: Clearing[], x: number, z: number) => cl.some((c) => (c.x - x) ** 2 + (c.z - z) ** 2 < c.r * c.r);

export function placeTrees(terrain: Terrain, track: Track, clear: Clearing[] = []): Placed[] {
  seed = 4242;
  const out: Placed[] = [];
  // a coarse grid of cells to keep trunks apart quickly
  const cell = new Map<number, Placed[]>();
  const key = (x: number, z: number) => Math.floor(x / 6) * 1000 + Math.floor(z / 6);
  const crowded = (x: number, z: number, d: number) => {
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) {
        const l = cell.get(key(x + i * 6, z + j * 6));
        if (l && l.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < d * d)) return true;
      }
    return false;
  };
  for (let i = 0; i < 40000 && out.length < 900; i++) {
    const x = (rnd() * 2 - 1) * 190,
      z = (rnd() * 2 - 1) * 190;
    const h = terrain.heightAt(x, z);
    if (h < WATER_LEVEL + 0.8 || lakeAmount(x, z) > 0.01 || inClearing(clear, x, z)) continue;
    const near = track.nearest(x, z, 46);
    const edge = near ? Math.abs(near.lat) - track.sample(near.i).half : 99;
    if (edge < 4.5) continue;
    // where trees grow: groves (patches of noise), the woods on the eastern rise, the band behind the lake, and the
    // hills that ring the land; the open meadow in the middle stays mostly open
    const grove = smooth(0.05, 0.3, fbm(x * 0.028 + 11, z * 0.028 - 5, 3));
    const woods =
      gauss(x, z, 98, -30, 46, 48) * 1.1 + gauss(x, z, 10, -178, 130, 26) * 1.0 + smooth(140, 175, Math.hypot(x, z)) * 0.9;
    const meadow = gauss(x, z, -6, 22, 52, 34);
    // near the road they are what you see, so slightly more of them
    const seen = edge < 30 ? 1.25 : 0.8;
    const want = Math.min(1, (grove * 0.75 + woods) * seen) * (1 - meadow * 0.85);
    if (rnd() > want) continue;
    if (crowded(x, z, 3.6)) continue;
    const high = h > 7 || Math.hypot(x, z) > 150;
    let kind = high ? (rnd() < 0.6 ? 4 : 0) : rnd() < 0.55 ? 0 : 1;
    if (edge < 25 && rnd() < 0.2) kind = rnd() < 0.55 ? 2 : 3;
    const p = { x, y: h, z, s: 0.75 + rnd() * 0.55, rot: rnd() * Math.PI * 2, kind };
    out.push(p);
    const k = key(x, z);
    if (!cell.has(k)) cell.set(k, []);
    cell.get(k)!.push(p);
  }
  return out;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const gauss = (x: number, z: number, cx: number, cz: number, rx: number, rz: number) =>
  Math.exp(-(((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2));

export function buildTrees(placed: Placed[], world: RAPIER.World, breakables?: Breakables) {
  const group = new THREE.Group();
  group.name = 'trees';
  const leaf = leafTexture();
  const sunDir = vec3(-0.45, 0.75, -0.48).normalize();

  for (let k = 0; k < KINDS.length; k++) {
    const kind = KINDS[k];
    const list = placed.filter((p) => p.kind === k);
    if (!list.length) continue;
    // crown
    let crownGeo: THREE.BufferGeometry;
    let coreGeo: THREE.BufferGeometry | null = null;
    if (kind.pine) {
      // three stacked cones of cards, narrowing upward
      const parts: THREE.BufferGeometry[] = [];
      for (let t = 0; t < 3; t++) {
        const g = crownGeometry(26, kind.rx * (1 - t * 0.28), 1.5, 1.3);
        g.translate(0, kind.trunkH + 1.2 + t * 1.6, 0);
        parts.push(g);
      }
      crownGeo = mergeGeos(parts);
    } else {
      crownGeo = crownGeometry(QUALITY.crownCards, kind.rx, kind.ry, QUALITY.crownCards > 80 ? 1.45 : 1.6);
      crownGeo.translate(0, kind.trunkH + kind.ry * 0.85, 0);
      coreGeo = coreGeometry(kind.rx * 0.5, kind.ry * 0.5);
      coreGeo.translate(0, kind.trunkH + kind.ry * 0.85, 0);
    }
    const crownMat = (leafy: boolean) => {
      const mat = new ToonMaterial(leafy ? { alphaTest: 0.5, side: THREE.DoubleSide } : {});
      const tint = (hash(instanceIndex) as N).mul(0.18).add(0.91);
      const facing = smoothstep(-0.3, 0.85, (normalWorld as N).dot(sunDir));
      const blotch = cornerNoise(0.5).mul(0.15);
      // the core sits a touch darker, as the inside of a crown would
      mat.colorNode = mix(color(kind.a), color(kind.b), facing.add(blotch).clamp()).mul(tint).mul(leafy ? 1 : 0.74) as N;
      if (leafy) mat.opacityNode = texture(leaf, uv()).r as N;
      // the crown sways with the wind, more at the top
      const ph = (hash(instanceIndex.add(7)) as N).mul(6.28);
      const sway = sin(time.mul(1.3).add(ph)).mul(0.5).add(sin(time.mul(2.1).add(ph.mul(1.7))).mul(0.25));
      const hgt = (positionLocal as N).y.div(kind.trunkH + kind.ry * 2).clamp();
      const wd = (WIND.dir as N).normalize();
      const amt = sway.mul(hgt).mul(hgt).mul(0.35).mul(WIND.strength);
      mat.positionNode = (positionLocal as N).add(vec3(wd.x.mul(amt), float(0), wd.y.mul(amt)));
      return mat;
    };
    const leafMat = crownMat(true);
    const coreMat = coreGeo ? crownMat(false) : null;
    // trunk
    const tg = new THREE.CylinderGeometry(0.16, 0.32, kind.trunkH + 1.2, 7);
    tg.translate(0, (kind.trunkH + 1.2) / 2 - 0.3, 0);
    const trunkMat = new ToonMaterial({ color: new THREE.Color(kind.trunk) });
    const m = new THREE.Matrix4(),
      q = new THREE.Quaternion(),
      sc = new THREE.Vector3();
    for (const area of byArea(list)) {
      const crowns = new THREE.InstancedMesh(crownGeo, leafMat, area.length);
      const cores = coreGeo && coreMat ? new THREE.InstancedMesh(coreGeo, coreMat, area.length) : null;
      const trunks = new THREE.InstancedMesh(tg, trunkMat, area.length);
      area.forEach((p, i) => {
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.rot);
        sc.setScalar(p.s);
        m.compose(new THREE.Vector3(p.x, p.y, p.z), q, sc);
        crowns.setMatrixAt(i, m);
        cores?.setMatrixAt(i, m);
        trunks.setMatrixAt(i, m);
        // a trunk the cars hit; its body stands at the foot of the tree, so a tree knocked loose falls over
        const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(p.x, p.y, p.z).setRotation(q).setCanSleep(true));
        world.createCollider(
          RAPIER.ColliderDesc.cylinder(1.6, 0.3 * p.s + 0.1)
            .setTranslation(0, 1.5, 0)
            .setMass(160)
            .setFriction(0.5)
            .setRestitution(0.2)
            .setCollisionGroups(groups(GROUP.prop, 0xffff)),
          body,
        );
        const crownY = (kind.pine ? kind.trunkH + 2.8 : kind.trunkH + kind.ry * 0.85) * p.s;
        const crownR = Math.max(1, (kind.pine ? kind.rx * 0.7 : Math.min(kind.rx, kind.ry) * 0.75) * p.s);
        breakables?.add({
          kind: 'tree', body, meshes: [crowns, trunks, ...(cores ? [cores] : [])], index: i,
          local: new THREE.Matrix4().makeScale(p.s, p.s, p.s),
          x: p.x, z: p.z, x2: p.x, z2: p.z, reach: 2.4 + 0.3 * p.s, hitSpeed: 14, blast: 1,
          // loose, it gets its crown as a ball, heavy and high up, so it topples and lies on its leaves
          onBreak: (pc) => [
            world.createCollider(
              RAPIER.ColliderDesc.ball(crownR).setTranslation(0, crownY, 0).setMass(260).setFriction(0.9).setRestitution(0.05)
                .setCollisionGroups(groups(GROUP.prop, 0xffff)),
              pc.body,
            ),
          ],
        });
      });
      // crowns cast shadows on the ground but not on themselves, or every crown is a dark lump
      crowns.receiveShadow = false;
      if (cores) cores.receiveShadow = false;
      for (const im of [crowns, trunks, ...(cores ? [cores] : [])]) {
        im.castShadow = true;
        if (im === trunks) im.receiveShadow = true;
        im.computeBoundingSphere();
        group.add(im);
      }
    }
  }
  return group;
}

function mergeGeos(list: THREE.BufferGeometry[]) {
  const pos: number[] = [],
    nrm: number[] = [],
    uvs: number[] = [],
    idx: number[] = [];
  let off = 0;
  for (const g of list) {
    const p = g.getAttribute('position'),
      n = g.getAttribute('normal'),
      u = g.getAttribute('uv');
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nrm.push(n.getX(i), n.getY(i), n.getZ(i));
      uvs.push(u.getX(i), u.getY(i));
    }
    const ix = g.getIndex()!;
    for (let i = 0; i < ix.count; i++) idx.push(ix.getX(i) + off);
    off += p.count;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  return g;
}

// ---------------- bushes and rocks ----------------

export function buildBushesAndRocks(terrain: Terrain, track: Track, world: RAPIER.World, clear: Clearing[] = [], breakables?: Breakables) {
  seed = 777;
  const group = new THREE.Group();
  group.name = 'bushes-rocks';
  const leaf = leafTexture();
  const sunDir = vec3(-0.45, 0.75, -0.48).normalize();

  // bushes: in clumps along the verges and round the meadow
  const bushes: Placed[] = [];
  for (let i = 0; i < 6000 && bushes.length < 520; i++) {
    const x = (rnd() * 2 - 1) * 170,
      z = (rnd() * 2 - 1) * 170;
    const h = terrain.heightAt(x, z);
    if (h < WATER_LEVEL + 0.5 || lakeAmount(x, z) > 0.01 || inClearing(clear, x, z)) continue;
    const near = track.nearest(x, z, 30);
    const edge = near ? Math.abs(near.lat) - track.sample(near.i).half : 30;
    if (edge < 1.8) continue;
    // most bushes hug the road a few metres out, in clumps
    const clump = Math.max(0, fbm(x * 0.05 - 3, z * 0.05 + 9, 2));
    const want = (edge < 9 ? 0.5 : 0.1) * (0.3 + clump * 2.2);
    if (rnd() > want) continue;
    bushes.push({ x, y: h, z, s: 0.7 + rnd() * 0.7, rot: rnd() * 6.28, kind: rnd() < 0.18 ? 1 : 0 });
  }
  const bushKinds = [
    { a: 0x4d8a30, b: 0xb3d452 },
    { a: 0x9c6a9e, b: 0xe8bfd9 }, // flowering: soft lilac
  ];
  bushKinds.forEach((bk, k) => {
    const list = bushes.filter((b) => b.kind === k);
    if (!list.length) return;
    const geo = crownGeometry(40, 2.0, 1.35, 1.3);
    geo.translate(0, 1.0, 0);
    const mat = new ToonMaterial({ alphaTest: 0.5, side: THREE.DoubleSide });
    const facing = smoothstep(-0.3, 0.85, (normalWorld as N).dot(sunDir));
    mat.colorNode = mix(color(bk.a), color(bk.b), facing).mul((hash(instanceIndex) as N).mul(0.2).add(0.9)) as N;
    mat.opacityNode = texture(leaf, uv()).r as N;
    // a solid heart, as the tree crowns have
    const coreGeo = coreGeometry(1.05, 0.72);
    coreGeo.translate(0, 0.9, 0);
    const coreMat = new ToonMaterial();
    coreMat.colorNode = mix(color(bk.a), color(bk.b), facing).mul((hash(instanceIndex) as N).mul(0.2).add(0.9)).mul(0.74) as N;
    const m = new THREE.Matrix4();
    for (const area of byArea(list)) {
      const im = new THREE.InstancedMesh(geo, mat, area.length);
      const core = new THREE.InstancedMesh(coreGeo, coreMat, area.length);
      area.forEach((p, i) => {
        m.compose(new THREE.Vector3(p.x, p.y - 0.1, p.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.rot), new THREE.Vector3(p.s, p.s, p.s));
        im.setMatrixAt(i, m);
        core.setMatrixAt(i, m);
      });
      for (const x of [im, core]) {
        x.castShadow = true;
        x.receiveShadow = false;
        x.computeBoundingSphere();
        group.add(x);
      }
    }
  });

  // rocks: pale cut stones near cliffs, banks and the shore, and a few in the meadow
  const rockGeo = new THREE.IcosahedronGeometry(1, 0);
  {
    const p = rockGeo.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i),
        y = p.getY(i),
        z = p.getZ(i);
      const k = 0.8 + 0.35 * Math.abs(Math.sin(x * 3.1 + y * 1.7 + z * 2.3));
      p.setXYZ(i, x * k * 1.2, Math.max(-0.4, y * k * 0.75), z * k);
    }
    rockGeo.computeVertexNormals();
  }
  const rocks: Placed[] = [];
  for (let i = 0; i < 5000 && rocks.length < 180; i++) {
    const x = (rnd() * 2 - 1) * 170,
      z = (rnd() * 2 - 1) * 170;
    const h = terrain.heightAt(x, z);
    if (inClearing(clear, x, z)) continue;
    const near = track.nearest(x, z, 30);
    const edge = near ? Math.abs(near.lat) - track.sample(near.i).half : 30;
    if (edge < 2.2) continue;
    const slope = Math.abs(terrain.heightAt(x + 1, z) - terrain.heightAt(x - 1, z)) + Math.abs(terrain.heightAt(x, z + 1) - terrain.heightAt(x, z - 1));
    const shore = Math.abs(h - WATER_LEVEL) < 1.2 ? 0.5 : 0;
    const want = Math.min(0.8, slope * 0.25) + shore + 0.015;
    if (rnd() > want) continue;
    rocks.push({ x, y: h, z, s: 0.5 + rnd() * rnd() * 1.8, rot: rnd() * 6.28, kind: 0 });
  }
  const rockMat = new ToonMaterial();
  rockMat.colorNode = mix(color(0xe9d6c6), color(0xcdb3a8), (hash(instanceIndex) as N)).mul(cornerNoise(1.7).mul(0.06).add(1)) as N;
  const m = new THREE.Matrix4();
  // the tilts are drawn in placement order, before splitting into areas, so the stones stay as they were
  const tilts = rocks.map(() => [rnd() * 0.4, rnd() * 0.4]);
  rocks.forEach((p, i) => ((p as Placed & { tilt: number[] }).tilt = tilts[i]));
  for (const area of byArea(rocks)) {
    const rim = new THREE.InstancedMesh(rockGeo, rockMat, area.length);
    area.forEach((p, i) => {
      const [tx, tz] = (p as Placed & { tilt: number[] }).tilt;
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(tx, p.rot, tz));
      m.compose(new THREE.Vector3(p.x, p.y + 0.15 * p.s, p.z), q, new THREE.Vector3(p.s, p.s, p.s));
      rim.setMatrixAt(i, m);
      if (p.s > 0.7) {
        const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(p.x, p.y + 0.15 * p.s, p.z).setRotation(q));
        world.createCollider(
          RAPIER.ColliderDesc.ball(p.s * 0.9).setMass(220 * p.s * p.s * p.s).setFriction(0.6).setRestitution(0.1).setCollisionGroups(groups(GROUP.prop, 0xffff)),
          body,
        );
        // only a blast moves a rock
        breakables?.add({
          kind: 'rock', body, meshes: [rim], index: i, local: new THREE.Matrix4().makeScale(p.s, p.s, p.s),
          x: p.x, z: p.z, x2: p.x, z2: p.z, reach: 0, hitSpeed: Infinity, blast: 0.7,
        });
      }
    });
    rim.castShadow = true;
    rim.receiveShadow = true;
    rim.computeBoundingSphere();
    group.add(rim);
  }
  void attribute;
  return group;
}
