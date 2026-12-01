// Where the hand-placed things go on Lakeside Loop: the windmill, fences on the outside of the fast bends, hay bales
// where cars run wide, and the spots where flocks of birds sit. Everything is worked out from the road itself, so it
// follows if the course changes.

import type { Track } from '../track/track';
import type { Terrain } from './terrain';
import type { Clearing } from './scenery';

export interface Layout {
  windmill: { x: number; y: number; z: number; facing: number };
  fences: { a: number; b: number; side: number; out: number }[];
  /** stretches of road along the top of a cliff, on side 1 (right) or -1 (left) */
  cliffs: { a: number; b: number; side: number }[];
  bales: { x: number; y: number; z: number; rot: number }[];
  birds: { x: number; z: number }[];
  clearings: Clearing[];
}

export function courseLayout(track: Track, terrain: Terrain): Layout {
  const at = (x: number, z: number) => track.nearest(x, z, 80)!.i;
  /** a point `out` metres beyond the edge of the road at sample i, on side 1 (right) or -1 (left) */
  const beside = (i: number, side: number, out: number) => {
    const s = track.sample(i);
    const off = s.half + out;
    const x = s.x + s.rx * off * side,
      z = s.z + s.rz * off * side;
    return { x, y: terrain.heightAt(x, z), z, heading: Math.atan2(s.tx, s.tz) };
  };
  /** the outside of the bend around sample i: left for a right-hander, right for a left-hander */
  const outside = (i: number) => {
    let k = 0;
    for (let j = -12; j <= 12; j++) k += track.sample(i + j).k;
    return k > 0 ? -1 : 1;
  };
  const clearings: Clearing[] = [];

  // the windmill stands in the meadow inside the first straight, where cars head away from the sun and see its lit
  // side, sails turned toward the start
  const wx = 14,
    wz = 46;
  const windmill = { x: wx, y: terrain.heightAt(wx, wz) - 0.3, z: wz, facing: -Math.PI / 2 };
  clearings.push({ x: wx, z: wz, r: 9 });

  // fences on the outside of the long right-hander, the drop off the plateau, and the second half of the wiggle
  const fences: Layout['fences'] = [];
  for (const [x, z, before, after] of [
    [70, 26, 26, 20],
    [-80, -30, 22, 18],
    [-48, 38, 14, 10],
  ]) {
    const i = at(x, z);
    fences.push({ a: i - before, b: i + after, side: outside(i), out: 2.6 });
  }

  // hay bales: a row on the outside of the last bend before the start, where a wide car clips them, and a few out in the meadow
  const bales: Layout['bales'] = [];
  {
    const i = at(-80, 46);
    const side = outside(i);
    for (let k = 0; k < 4; k++) {
      const p = beside(i - 6 + Math.round(k * 3.4), side, 1.6 + (k % 2) * 0.5);
      bales.push({ x: p.x, y: p.y, z: p.z, rot: p.heading + Math.PI / 2 + (k - 1.5) * 0.15 });
    }
    // and three on the inside of the start straight, as if waiting to be collected
    const j = at(-30, 66);
    for (let k = 0; k < 3; k++) {
      const p = beside(j + k * 7, -1, 6 + k * 2.5);
      bales.push({ x: p.x, y: p.y, z: p.z, rot: k * 0.9 });
    }
  }
  for (const b of bales) clearings.push({ x: b.x, z: b.z, r: 2.6 });

  // birds sit in the grass a few metres off the road, where cars will pass and scare them
  const birds: Layout['birds'] = [];
  for (const [x, z, side, out] of [
    [-40, 66, -1, 7],
    [40, 54, -1, 8],
    [78, -8, 1, 9],
    [0, -63, -1, 7],
    [-82, -12, 1, 8],
    [-30, 18, -1, 8],
  ]) {
    const p = beside(at(x, z), side, out);
    birds.push({ x: p.x, z: p.z });
    clearings.push({ x: p.x, z: p.z, r: 5 });
  }

  // the edge of every cliff the road runs along: where the land falls away more than 8 m within 7 m of the road
  const cliffs: Layout['cliffs'] = [];
  const N = track.samples.length;
  for (const side of [-1, 1]) {
    let start = -1;
    for (let i = 0; i <= N; i++) {
      const p = beside(i % N, side, 7);
      const s = track.sample(i % N);
      const steep = i < N && terrain.heightAt(s.x, s.z) - p.y > 8;
      if (steep && start < 0) start = i;
      if (!steep && start >= 0) {
        if (i - start > 6) cliffs.push({ a: start, b: i - 1, side });
        start = -1;
      }
    }
  }

  return { windmill, fences, cliffs, bales, birds, clearings };
}
