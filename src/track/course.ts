// The first course: "Lakeside Loop". A small circuit round a meadow, up over a wooded rise with a jump at the top,
// down along a cliff above the lake, through a left-right wiggle and back to the start.
//
// x runs east, z runs south (so on the map the lake is at the top), y is up. Heights in metres.

import { Track, type ControlPoint, type Bump } from './track';

export const WATER_LEVEL = -3.2;

// y here is lift above the land (negative: a cutting); the road follows the ground, smoothed
const points: ControlPoint[] = [
  { x: -62, z: 62, y: 0.2 }, // start line, heading east along the bottom of the meadow
  { x: -18, z: 66, y: 0.2 },
  { x: 28, z: 60, y: 0.3 },
  { x: 62, z: 40, y: 0.4 }, // long right-hander
  { x: 78, z: 6, y: 0.2 },
  { x: 74, z: -26, y: 0.0 }, // climbing into the woods
  { x: 52, z: -48, y: 0.6 }, // the top: jump
  { x: 22, z: -60, y: 0.2 },
  { x: -14, z: -64, y: 0.0 }, // the ledge: cliff down to the lake on the right
  { x: -50, z: -62, y: 0.0 },
  { x: -78, z: -42, y: 0.0 }, // right-hander down off the plateau
  { x: -82, z: -12, y: 0.2 },
  { x: -56, z: 2, y: 0.2, w: 6.0 }, // into the wiggle: left
  { x: -30, z: 18, y: 0.2, w: 6.0 },
  { x: -48, z: 38, y: 0.2 }, // and right
  { x: -80, z: 46, y: 0.2 },
];

const bumps: Bump[] = [];

export function buildTrack() {
  const t0 = new Track(points, [], 1, naturalHeight);
  // the kicker sits just after the highest point of the rise, so the car takes off over the crest
  let top = 0;
  for (let i = 0; i < t0.samples.length; i++) if (t0.samples[i].y > t0.samples[top].y) top = i;
  bumps.length = 0;
  bumps.push({ at: t0.samples[top].s + 4, up: 16, down: 14, h: 1.4 });
  return new Track(points, bumps, 1, naturalHeight);
}

// ---------------- the land around the road ----------------

function hash(x: number, y: number) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function vnoise(x: number, y: number) {
  const ix = Math.floor(x),
    iy = Math.floor(y),
    fx = x - ix,
    fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx),
    uy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy),
    b = hash(ix + 1, iy),
    c = hash(ix, iy + 1),
    d = hash(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}
export function fbm(x: number, y: number, oct = 4) {
  let v = 0,
    a = 0.5,
    f = 1;
  for (let i = 0; i < oct; i++) {
    v += a * (vnoise(x * f, y * f) * 2 - 1);
    f *= 2.03;
    a *= 0.5;
  }
  return v;
}
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const gauss = (x: number, z: number, cx: number, cz: number, rx: number, rz: number) =>
  Math.exp(-(((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2));

/** How deep the lake is at (x, z): 0 on land, 1 well out in the water. Its south shore runs right under the cliff
 * road; its other shores are gentle. */
export function lakeAmount(x: number, z: number) {
  const wob = fbm(x * 0.05, z * 0.05, 3) * 2.5;
  // the south shore runs right under the ledge road along the top of the course, and drops steeply
  const shore = -71.5 - 0.0016 * (x + 14) * (x + 14) + wob;
  const south = smooth(0, 4, shore - z);
  // the other shores: a wandering oval, with a bay in the north-east and a point in the west
  const dx = (x + 10) / 100,
    dz = (z + 112) / 46;
  let r = Math.sqrt(dx * dx + dz * dz);
  r += fbm(x * 0.022 + 4, z * 0.022 - 2, 3) * 0.16;
  r -= 0.12 * gauss(x, z, 60, -132, 26, 18);
  r += 0.16 * gauss(x, z, -92, -108, 18, 16);
  const oval = smooth(1.0, 0.86, r);
  return south * oval;
}

/** The land as it would be without the road. */
export function naturalHeight(x: number, z: number) {
  let h = 1.0 + fbm(x * 0.016, z * 0.016, 4) * 2.6 + fbm(x * 0.07, z * 0.07, 2) * 0.45;
  // the plateau between the meadow and the lake: the ledge road runs along its far edge
  const plateau = smooth(-6, -44, z) * smooth(112, 78, Math.abs(x + 4));
  h += 6.5 * plateau;
  // the wooded rise in the east and the ridge behind the lake
  h += 9 * gauss(x, z, 98, -30, 44, 46);
  h += 11 * gauss(x, z, 10, -190, 110, 30);
  // land never dips under the water outside the lake (no stray puddles in the meadow)
  h = Math.max(h, WATER_LEVEL + 1.6);
  const lake = lakeAmount(x, z);
  h = h * (1 - lake) + (WATER_LEVEL - 6) * lake;
  // far away the land rolls up into hills that close the view
  const r = Math.hypot(x / 1.1, z);
  h += smooth(150, 230, r) * (10 + fbm(x * 0.01, z * 0.01, 3) * 12);
  return h;
}
