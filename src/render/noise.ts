// Noise read from a picture instead of worked out per pixel. Painting the ground, the water and the trees used to
// compute several gradient and cell noises for every pixel on screen, which was a third of each frame. This one small
// tiling picture holds the same kinds of noise, made once at start; a shader reads it at whatever scale it needs.
//
//   r, g: smooth gradient noise, 16 cells across the picture (two unrelated patterns)
//   b:    distance to the nearest of 12 x 12 scattered points (stones, pebbles), 0..0.5 cell stored as 0..1
//   a:    smooth gradient noise, 40 cells across (finer, for patches and gravel)
//
// Gradient noise is stored as n * 0.5 + 0.5, so `x * 2 - 1` gets back a value in about -1..1 (like mx_noise_float).

import * as THREE from 'three/webgpu';

export const DETAIL = { size: 512, rg: 16, a: 40, cells: 12 };

function hash2(x: number, y: number, s: number) {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return h >>> 0;
}

/** gradient noise (the MaterialX kind), tiling every `period` cells */
function perlin(x: number, y: number, period: number, s: number) {
  const X = Math.floor(x),
    Y = Math.floor(y);
  const fx = x - X,
    fy = y - Y;
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const g = (ix: number, iy: number, dx: number, dy: number) => {
    const h = hash2(((ix % period) + period) % period, ((iy % period) + period) % period, s) & 7;
    const u = h < 4 ? dx : dy;
    const v = 2 * (h < 4 ? dy : dx);
    return (h & 1 ? -u : u) + (h & 2 ? -v : v);
  };
  const u = fade(fx),
    v = fade(fy);
  const a = g(X, Y, fx, fy),
    b = g(X + 1, Y, fx - 1, fy),
    c = g(X, Y + 1, fx, fy - 1),
    d = g(X + 1, Y + 1, fx - 1, fy - 1);
  const ab = a + (b - a) * u,
    cd = c + (d - c) * u;
  return 0.6616 * (ab + (cd - ab) * v);
}

/** distance to the nearest scattered point, one point per cell, tiling every `period` cells */
function worley(x: number, y: number, period: number) {
  const X = Math.floor(x),
    Y = Math.floor(y);
  let best = 9;
  for (let j = -1; j <= 1; j++)
    for (let i = -1; i <= 1; i++) {
      const cx = X + i,
        cy = Y + j;
      const wx = ((cx % period) + period) % period,
        wy = ((cy % period) + period) % period;
      const px = cx + (hash2(wx, wy, 91) & 0xffff) / 65536,
        py = cy + (hash2(wx, wy, 173) & 0xffff) / 65536;
      const d = (px - x) ** 2 + (py - y) ** 2;
      if (d < best) best = d;
    }
  return Math.sqrt(best);
}

function detailTexture() {
  const { size, rg, a, cells } = DETAIL;
  const data = new Uint8Array(size * size * 4);
  const to8 = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size,
        v = (y + 0.5) / size;
      const k = (y * size + x) * 4;
      data[k] = to8(perlin(u * rg, v * rg, rg, 1) * 0.5 + 0.5);
      data[k + 1] = to8(perlin(u * rg, v * rg, rg, 2) * 0.5 + 0.5);
      data[k + 2] = to8(worley(u * cells, v * cells, cells) * 2);
      data[k + 3] = to8(perlin(u * a, v * a, a, 3) * 0.5 + 0.5);
    }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export const detailTex = detailTexture();
