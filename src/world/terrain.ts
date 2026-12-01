// The ground: one height grid, a metre apart, with the road pressed into it. The same grid is the physics floor
// (a Rapier heightfield) and the drawn land, so what you see is what you drive on.
//
// Next to the grid a small "field" picture is kept, one texel per grid point, that shaders read:
//   r: height of the ground
//   g: signed distance to the right of the nearest road centre line (metres)
//   b: half the road's width there (metres)
//   a: how much grass grows here, 0..1

import { Track } from '../track/track';
import { naturalHeight, lakeAmount, fbm, WATER_LEVEL } from '../track/course';

export const TERRAIN_SIZE = 384; // metres, centred on the origin
export const TERRAIN_RES = 1; // metres between grid points
export const TERRAIN_N = TERRAIN_SIZE / TERRAIN_RES + 1; // grid points per side

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export class Terrain {
  readonly n = TERRAIN_N;
  readonly size = TERRAIN_SIZE;
  readonly half = TERRAIN_SIZE / 2;
  /** heights, row by row: index = iz * n + ix */
  readonly heights: Float32Array;
  /** rgba per grid point, see the top of this file */
  readonly field: Float32Array;

  constructor(readonly track: Track) {
    const n = this.n;
    this.heights = new Float32Array(n * n);
    this.field = new Float32Array(n * n * 4);
    for (let iz = 0; iz < n; iz++) {
      for (let ix = 0; ix < n; ix++) {
        const x = ix * TERRAIN_RES - this.half,
          z = iz * TERRAIN_RES - this.half;
        const k = iz * n + ix;
        const near = track.nearest(x, z, 46);
        const nat = naturalHeight(x, z);
        let h = nat,
          lat = 99,
          half = 6;
        if (near) {
          const s = track.sample(near.i);
          lat = near.lat;
          half = s.half;
          const roadY = track.surfaceY(near.i, near.lat, near.along);
          const e = Math.abs(lat) - half; // metres beyond the edge of the road (negative on it)
          // the road itself and a short flat shoulder
          const shoulder = 0.8;
          if (e <= shoulder) {
            // a slight crown: the edges sit 4 cm below the middle, so rain would run off
            h = roadY - 0.04 * smooth(0, half, Math.abs(lat)) - 0.08 * smooth(0, shoulder, e);
          } else {
            const diff = nat - (roadY - 0.12);
            // how far out the land takes to come back to its own height: a sheer drop where it is much lower
            // (a cliff), a cut bank where it is much higher, a long easy blend where it is about level
            const width = diff < 0 ? lerp(14, 1.4, smooth(0.5, 4, -diff)) : lerp(14, 3 + diff * 0.45, smooth(0.5, 4, diff));
            const t = smooth(shoulder, shoulder + width, e);
            h = lerp(roadY - 0.12, nat, t);
          }
        }
        this.heights[k] = h;
        // grass grows on land that is not road, not under water and not too steep (worked out below)
        const lake = lakeAmount(x, z);
        const off = Math.abs(lat) - half;
        let grass = smooth(0.4, 1.6, off) * (1 - smooth(-0.6, 0.2, WATER_LEVEL + 0.4 - h)) * (1 - lake * 0.2);
        // a few bare patches and worn spots so it isn't a carpet
        grass *= smooth(-0.62, -0.4, fbm(x * 0.05 + 3.1, z * 0.05 - 7.3, 3));
        this.field[k * 4 + 0] = h;
        this.field[k * 4 + 1] = Math.abs(lat); // only the distance matters to the paint, and it keeps the blend between texels honest
        this.field[k * 4 + 2] = half;
        this.field[k * 4 + 3] = grass;
      }
    }
    // steep ground (cliffs, cut banks) is bare rock: no grass
    for (let iz = 1; iz < n - 1; iz++) {
      for (let ix = 1; ix < n - 1; ix++) {
        const k = iz * n + ix;
        const dx = (this.heights[k + 1] - this.heights[k - 1]) / (2 * TERRAIN_RES);
        const dz = (this.heights[k + n] - this.heights[k - n]) / (2 * TERRAIN_RES);
        const slope = Math.hypot(dx, dz);
        this.field[k * 4 + 3] *= 1 - smooth(0.7, 1.2, slope);
      }
    }
  }

  /** Ground height at (x, z), bilinear between grid points. */
  heightAt(x: number, z: number) {
    const fx = Math.max(0, Math.min(this.n - 1.001, (x + this.half) / TERRAIN_RES));
    const fz = Math.max(0, Math.min(this.n - 1.001, (z + this.half) / TERRAIN_RES));
    const ix = Math.floor(fx),
      iz = Math.floor(fz),
      tx = fx - ix,
      tz = fz - iz;
    const n = this.n,
      H = this.heights;
    const a = H[iz * n + ix],
      b = H[iz * n + ix + 1],
      c = H[(iz + 1) * n + ix],
      d = H[(iz + 1) * n + ix + 1];
    return lerp(lerp(a, b, tx), lerp(c, d, tx), tz);
  }

  /** Field value (see top) at (x, z), bilinear. */
  fieldAt(x: number, z: number, ch: number) {
    const fx = Math.max(0, Math.min(this.n - 1.001, (x + this.half) / TERRAIN_RES));
    const fz = Math.max(0, Math.min(this.n - 1.001, (z + this.half) / TERRAIN_RES));
    const ix = Math.floor(fx),
      iz = Math.floor(fz),
      tx = fx - ix,
      tz = fz - iz;
    const n = this.n,
      F = this.field;
    const g = (i: number, j: number) => F[(j * n + i) * 4 + ch];
    return lerp(lerp(g(ix, iz), g(ix + 1, iz), tx), lerp(g(ix, iz + 1), g(ix + 1, iz + 1), tx), tz);
  }
}
