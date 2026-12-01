// The road: a closed loop through control points, sampled every metre. Everything else (the ground, the grass, the
// camera, later the knockouts) asks the track where the road is.

export interface ControlPoint {
  x: number;
  z: number;
  /** height of the road here; when the track follows the ground, how far above the ground (a fill) or below it
   * (a cutting) */
  y: number;
  /** half the width of the road here, metres (default ROAD_HALF) */
  w?: number;
}

export interface TrackSample {
  x: number;
  y: number;
  z: number;
  /** distance along the loop from the start line, metres */
  s: number;
  /** unit direction of travel, in the ground plane */
  tx: number;
  tz: number;
  /** unit vector to the right of travel */
  rx: number;
  rz: number;
  /** signed curvature, 1/m: positive bends right */
  k: number;
  /** cross slope of the road surface, metres of rise per metre to the right */
  bank: number;
  /** half the width of the road, metres */
  half: number;
}

export const ROAD_HALF = 6.5;

function catmull(p0: number, p1: number, p2: number, p3: number, t: number) {
  const t2 = t * t,
    t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

/** Height bumps along the road on top of the smooth line: a jump kicker, a dip. */
export interface Bump {
  /** where along the loop, metres */
  at: number;
  /** length of the rise, metres */
  up: number;
  /** length of the fall after the top, metres */
  down: number;
  /** height at the top, metres */
  h: number;
}

export class Track {
  readonly samples: TrackSample[] = [];
  readonly length: number;
  private grid = new Map<number, number[]>();
  private readonly cell = 10;

  constructor(points: ControlPoint[], bumps: Bump[] = [], step = 1, ground?: (x: number, z: number) => number) {
    // 1. dense polyline through the control points
    const dense: { x: number; y: number; z: number; w: number }[] = [];
    const n = points.length;
    for (let i = 0; i < n; i++) {
      const p0 = points[(i - 1 + n) % n],
        p1 = points[i],
        p2 = points[(i + 1) % n],
        p3 = points[(i + 2) % n];
      const segLen = Math.hypot(p2.x - p1.x, p2.z - p1.z);
      const m = Math.max(8, Math.ceil(segLen * 2));
      for (let j = 0; j < m; j++) {
        const t = j / m;
        dense.push({
          x: catmull(p0.x, p1.x, p2.x, p3.x, t),
          z: catmull(p0.z, p1.z, p2.z, p3.z, t),
          y: catmull(p0.y, p1.y, p2.y, p3.y, t),
          w: catmull(p0.w ?? ROAD_HALF, p1.w ?? ROAD_HALF, p2.w ?? ROAD_HALF, p3.w ?? ROAD_HALF, t),
        });
      }
    }
    // 2. resample at an even step along the arc
    const cum = [0];
    for (let i = 1; i <= dense.length; i++) {
      const a = dense[i - 1],
        b = dense[i % dense.length];
      cum.push(cum[i - 1] + Math.hypot(b.x - a.x, b.z - a.z));
    }
    const total = cum[dense.length];
    const count = Math.round(total / step);
    this.length = total;
    let j = 0;
    const raw: { x: number; y: number; z: number; w: number; s: number }[] = [];
    for (let i = 0; i < count; i++) {
      const s = (i / count) * total;
      while (cum[j + 1] < s) j++;
      const a = dense[j],
        b = dense[(j + 1) % dense.length];
      const t = (s - cum[j]) / Math.max(1e-6, cum[j + 1] - cum[j]);
      raw.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t, w: a.w + (b.w - a.w) * t, s });
    }
    // 3. heights: smooth the line, then add the bumps
    const N = raw.length;
    // following the ground: the road takes the land's height plus the control points' lift, smoothed well so grades
    // stay gentle; the land is then pressed to fit the road (cuttings and embankments)
    let ys = raw.map((r) => (ground ? ground(r.x, r.z) + r.y : r.y));
    for (let pass = 0; pass < (ground ? 40 : 6); pass++) {
      ys = ys.map((_, i) => (ys[(i - 2 + N) % N] + ys[(i - 1 + N) % N] * 2 + ys[i] * 3 + ys[(i + 1) % N] * 2 + ys[(i + 2) % N]) / 9);
    }
    const loopDist = (a: number, b: number) => {
      let d = a - b;
      if (d > total / 2) d -= total;
      if (d < -total / 2) d += total;
      return d;
    };
    for (let i = 0; i < N; i++) {
      for (const b of bumps) {
        const d = loopDist(raw[i].s, b.at);
        if (d < 0 && d > -b.up) {
          const t = 1 + d / b.up; // 0 at the foot, 1 at the top
          ys[i] += b.h * t * t; // a kicker: shallow at first, steepest at the lip
        } else if (d >= 0 && d < b.down) {
          const t = d / b.down;
          ys[i] += b.h * (1 - t * t * (3 - 2 * t)); // the far side: falls away so the car flies
        }
      }
    }
    // 4. directions, curvature, banking
    for (let i = 0; i < N; i++) {
      const a = raw[(i - 1 + N) % N],
        b = raw[(i + 1) % N];
      let tx = b.x - a.x,
        tz = b.z - a.z;
      const l = Math.hypot(tx, tz) || 1;
      tx /= l;
      tz /= l;
      // right of travel: with y up, facing (tx, tz), the right hand points to (-tz, tx)
      const rx = -tz,
        rz = tx;
      this.samples.push({ x: raw[i].x, y: ys[i], z: raw[i].z, s: raw[i].s, tx, tz, rx, rz, k: 0, bank: 0, half: raw[i].w });
    }
    for (let i = 0; i < N; i++) {
      const a = this.samples[(i - 3 + N) % N],
        b = this.samples[(i + 3) % N];
      // the angle turned over six metres, positive when the new heading leans toward the right-hand side
      const ds = 6 * step;
      const cross = a.tx * b.tz - a.tz * b.tx;
      const dot = a.tx * b.tx + a.tz * b.tz;
      const ang = Math.atan2(cross, dot);
      const toward = b.tx * a.rx + b.tz * a.rz;
      this.samples[i].k = (Math.sign(toward) * Math.abs(ang)) / ds;
    }
    // smooth curvature, then bank into the bends (the inside of a bend is lower)
    let ks = this.samples.map((s) => s.k);
    for (let pass = 0; pass < 8; pass++) ks = ks.map((_, i) => (ks[(i - 1 + N) % N] + ks[i] * 2 + ks[(i + 1) % N]) / 4);
    for (let i = 0; i < N; i++) {
      this.samples[i].k = ks[i];
      // a right-hand bend: the right side (inside) is lower, so the rise to the right is negative
      this.samples[i].bank = Math.max(-0.16, Math.min(0.16, -ks[i] * 4.2));
    }
    // 5. a bucket grid for nearest-sample lookups
    for (let i = 0; i < N; i++) {
      const key = this.key(Math.floor(this.samples[i].x / this.cell), Math.floor(this.samples[i].z / this.cell));
      let list = this.grid.get(key);
      if (!list) this.grid.set(key, (list = []));
      list.push(i);
    }
  }

  private key(cx: number, cz: number) {
    return (cx + 1000) * 4000 + (cz + 1000);
  }

  sample(i: number) {
    const N = this.samples.length;
    return this.samples[((i % N) + N) % N];
  }

  /** The nearest road sample to (x, z) within `reach` metres, with the signed offset to the right of the road. */
  nearest(x: number, z: number, reach = 30): { i: number; d: number; lat: number; along: number } | null {
    const r = Math.ceil(reach / this.cell);
    const cx = Math.floor(x / this.cell),
      cz = Math.floor(z / this.cell);
    let best = -1,
      bestD = reach * reach;
    for (let gx = cx - r; gx <= cx + r; gx++) {
      for (let gz = cz - r; gz <= cz + r; gz++) {
        const list = this.grid.get(this.key(gx, gz));
        if (!list) continue;
        for (const i of list) {
          const s = this.samples[i];
          const d = (s.x - x) ** 2 + (s.z - z) ** 2;
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
      }
    }
    if (best < 0) return null;
    // refine against the segment to the neighbour on the near side, so the offset is smooth between samples
    const s = this.samples[best];
    const along = (x - s.x) * s.tx + (z - s.z) * s.tz;
    const lat = (x - s.x) * s.rx + (z - s.z) * s.rz;
    return { i: best, d: Math.sqrt(bestD), lat, along };
  }

  /** Height of the road surface at a sample, `lat` metres to the right of the centre line. */
  surfaceY(i: number, lat: number, along = 0) {
    const a = this.sample(i);
    const b = this.sample(i + (along >= 0 ? 1 : -1));
    const t = Math.min(1, Math.abs(along) / 1);
    const y = a.y + (b.y - a.y) * t;
    const bank = a.bank + (b.bank - a.bank) * t;
    return y + lat * bank;
  }
}
