// How every surface takes the light: two tones, no physics.
//
// A surface is its own colour times a warm light where the sun reaches it, and its own colour times a cool violet
// shade where it doesn't, with a soft turn between the two by how far the face looks away from the sun, and the
// sun's cast shadows into the same mix. There is no sky light, no bounce and no tone curve, so colours come out as
// they were picked: a red thing in shadow is a deep red-violet, never grey. This is the idea behind Bruno Simon's
// folio-2025 (MIT), written fresh here.
//
// Other lights (lamps, explosions) add on top in the ordinary way.

import * as THREE from 'three/webgpu';
import { uniform, smoothstep, normalView, diffuseColor, positionViewDirection, positionWorld, min, max, float, vec3, pow, time, texture } from 'three/tsl';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

const srgb = (hex: number) => new THREE.Color(hex);

/** The sun light, the shade, and the soft turn between them. Changed by the time of day. */
export const LIGHT = {
  light: uniform(srgb(0xfff1dc).multiplyScalar(1.08)),
  shade: uniform(srgb(0x6a62d8).multiplyScalar(0.92)),
  /** from which cosine to which the face turns from shade to light (very soft, as Bruno's) */
  core: [-0.2, 1.0] as [number, number],
};

/** Shadows of clouds drifting over the land: soft patches a few tens of metres across that slide by with the wind.
 * They come from a small tiling picture of soft noise made once at start, so they cost one texture read a pixel. */
export const CLOUDS = {
  /** how many metres one tile of the cloud picture covers */
  size: uniform(150),
  /** how they drift, metres per second (x, z) */
  drift: uniform(new THREE.Vector2(2.4, 1.1)),
  /** how much of the sky is cloud (higher: less), and how soft their edges are */
  cover: uniform(0.56),
  soft: uniform(0.12),
  /** how much sun a cloud takes away */
  dark: uniform(0.5),
};

function cloudTexture(size = 256) {
  let seed = 2024;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const octaves = [
    { cells: 4, amp: 1 },
    { cells: 8, amp: 0.5 },
    { cells: 16, amp: 0.25 },
    { cells: 32, amp: 0.12 },
  ].map((o) => ({ ...o, grid: Float32Array.from({ length: o.cells * o.cells }, rnd) }));
  const total = octaves.reduce((a, o) => a + o.amp, 0);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let v = 0;
      for (const o of octaves) {
        const fx = (x / size) * o.cells,
          fy = (y / size) * o.cells;
        const ix = Math.floor(fx),
          iy = Math.floor(fy);
        let tx = fx - ix,
          ty = fy - iy;
        tx = tx * tx * (3 - 2 * tx);
        ty = ty * ty * (3 - 2 * ty);
        const g = (i: number, j: number) => o.grid[((j + o.cells) % o.cells) * o.cells + ((i + o.cells) % o.cells)];
        const a = g(ix, iy) + (g(ix + 1, iy) - g(ix, iy)) * tx;
        const b = g(ix, iy + 1) + (g(ix + 1, iy + 1) - g(ix, iy + 1)) * tx;
        v += (a + (b - a) * ty) * o.amp;
      }
      const k = (y * size + x) * 4;
      data[k] = data[k + 1] = data[k + 2] = Math.round((v / total) * 255);
      data[k + 3] = 255;
    }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}
const cloudTex = cloudTexture();
/** The same soft tiling noise, for anything that wants cheap noise from a texture instead of computing it. */
export const noiseTex = cloudTex;

function cloudShade(): N {
  const uvc = (positionWorld as N).xz.sub((CLOUDS.drift as N).mul(time)).div(CLOUDS.size);
  const n = (texture(cloudTex, uvc) as N).r;
  return float(1).sub(smoothstep(CLOUDS.cover, (CLOUDS.cover as N).add(CLOUDS.soft), n).mul(CLOUDS.dark));
}

/** The sun itself: white at strength 1, so the colour it hands the shader is exactly its cast-shadow amount. */
export const sun = new THREE.DirectionalLight(0xffffff, 1);
sun.name = 'sun';

class TwoToneLighting extends THREE.LightingModel {
  constructor(private shine: number) {
    super();
  }
  direct(input: any) {
    const { lightDirection, lightColor, reflectedLight, lightNode } = input;
    const nl = (normalView as N).dot(lightDirection);
    if (lightNode && lightNode.light === sun) {
      const cast = (lightColor as N).x.clamp();
      const lit = min(smoothstep(LIGHT.core[0], LIGHT.core[1], nl), cast).mul(cloudShade());
      reflectedLight.directDiffuse.addAssign((diffuseColor as N).rgb.mul((LIGHT.light as N).sub(LIGHT.shade)).mul(lit));
      if (this.shine > 0) {
        // a tight highlight and a soft sheen, only where the sun reaches: paint and glass
        const h = (lightDirection as N).add(positionViewDirection).normalize();
        const nh = (normalView as N).dot(h).clamp();
        const spec = pow(nh, float(90)).mul(2.2).add(pow(nh, float(12)).mul(0.12));
        reflectedLight.directSpecular.addAssign((LIGHT.light as N).mul(spec).mul(lit).mul(this.shine));
      }
      return;
    }
    // any other lamp: a face is in its light or out of it, with a soft band between
    const band = smoothstep(-0.05, 0.45, nl);
    reflectedLight.directDiffuse.addAssign((diffuseColor as N).rgb.mul(lightColor).mul(band));
  }
  indirect(input: any) {
    const ctx = input.context ?? input;
    ctx.reflectedLight.indirectDiffuse.addAssign((diffuseColor as N).rgb.mul(LIGHT.shade));
    if (this.shine > 0) {
      // the sky in the paint: faces that look up and away catch a pale rim of it
      const up = max((normalView as N).dot((positionViewDirection as N)).oneMinus(), 0);
      ctx.reflectedLight.indirectSpecular.addAssign(vec3(0.75, 0.82, 1.0).mul(pow(up, float(4))).mul(0.35 * this.shine));
    }
  }
}

/** The material for almost everything: a colour (or a colour node) lit in two tones. */
export class ToonMaterial extends THREE.MeshLambertNodeMaterial {
  shine = 0;
  constructor(params: THREE.MeshLambertNodeMaterialParameters & { shine?: number } = {}) {
    const { shine, ...rest } = params;
    super(rest);
    this.shine = shine ?? 0;
  }
  setupLightingModel() {
    return new TwoToneLighting(this.shine) as any;
  }
}

export function toon(colorHex: number, extra: THREE.MeshLambertNodeMaterialParameters & { shine?: number } = {}) {
  return new ToonMaterial({ color: srgb(colorHex), ...extra });
}
