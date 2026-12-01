// The renderer and the finish of the picture: WebGPU where the browser has it, WebGL 2 where not (`?gl=1` forces
// that, to compare). No tone curve. The haze is a gradient across the screen that the sky shares, so far land and
// sky melt into one wash; the top and bottom of the picture are blurred like a tilt-shift lens, which is most of what
// makes a landscape read as a model on a table.

import * as THREE from 'three/webgpu';
import { pass, uniform, mix, screenUV, smoothstep, fog, rangeFogFactor, vec4, abs, float, vec2, max, length, Fn, texture, screenCoordinate, fract, dot, cos, sin, add } from 'three/tsl';
import { gaussianBlur } from 'three/examples/jsm/tsl/display/GaussianBlurNode.js';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { QUALITY, params } from '../config';
import { sun } from './lighting';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

export const HAZE = {
  a: uniform(new THREE.Color(0xa9dfe6)),
  b: uniform(new THREE.Color(0xf4cdbf)),
  near: uniform(120),
  far: uniform(420),
};

export const TILT = {
  /** where the blur starts, as a distance from the middle row of the picture (0..0.5), and where it is full */
  from: uniform(0.16),
  to: uniform(0.48),
  /** how strong the blur is at full, in pixels at 1080 rows */
  sigma: 5,
};

/**
 * Soft shadow edges for less: four hardware-filtered reads of the shadow map, two near and two further out, turned
 * a different way at each pixel so the edge comes out as a fine soft dither instead of steps. The stock filter does
 * five reads, each with its own square root, sine and cosine.
 */
const SHADOW_SOFT = 3; // texels
const softShadow = Fn(({ depthTexture, shadowCoord }: { depthTexture: THREE.DepthTexture; shadowCoord: N }) => {
  const r = float(SHADOW_SOFT / QUALITY.shadowMap);
  const ign = fract(float(52.9829189).mul(fract(dot((screenCoordinate as N).xy, vec2(0.06711056, 0.00583715)))));
  const phi = ign.mul(Math.PI * 2);
  const c = cos(phi).mul(r),
    s = sin(phi).mul(r);
  const tap = (x: number, y: number) =>
    (texture(depthTexture, shadowCoord.xy.add(vec2(c.mul(x).sub(s.mul(y)), s.mul(x).add(c.mul(y))))) as N).compare(shadowCoord.z);
  return add(tap(0.45, 0), tap(0, 0.95), tap(-0.45, 0), tap(0, -0.95)).mul(0.25);
});

export class View {
  readonly renderer: THREE.WebGPURenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  pipeline!: THREE.RenderPipeline;

  constructor(container: HTMLElement) {
    const forceWebGL = params.get('gl') === '1';
    this.renderer = new THREE.WebGPURenderer({ antialias: QUALITY.msaa, forceWebGL, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.setSize(innerWidth, innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(24, innerWidth / innerHeight, 2, 1200);

    // haze and sky: one gradient from the top-left corner across the picture
    const haze = mix(HAZE.a, HAZE.b, smoothstep(0.0, 1.25, length((screenUV as N).sub(vec2(0, 1)).mul(vec2(1, 1)))));
    this.scene.fogNode = fog(haze, rangeFogFactor(HAZE.near, HAZE.far)) as N;
    this.scene.backgroundNode = haze as N;

    sun.castShadow = true;
    sun.shadow.mapSize.set(QUALITY.shadowMap, QUALITY.shadowMap);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.04;
    sun.shadow.radius = SHADOW_SOFT;
    (sun.shadow as unknown as { filterNode: unknown }).filterNode = softShadow;
    this.scene.add(sun, sun.target);

    addEventListener('resize', () => this.resize());
  }

  async init() {
    await this.renderer.init();
    this.buildPipeline();
  }

  get backend() {
    return (this.renderer.backend as N).isWebGPUBackend ? 'WebGPU' : 'WebGL 2';
  }

  private buildPipeline() {
    const scenePass = pass(this.scene, this.camera);
    const color = scenePass.getTextureNode('output') as N;
    let out: N = color;
    if (QUALITY.tiltShift) {
      const dy = abs((screenUV as N).y.sub(0.5));
      const m = smoothstep(TILT.from, TILT.to, dy);
      const soft = gaussianBlur(color, null, TILT.sigma, { resolutionScale: 0.5 }) as N;
      out = mix(color, soft, m);
    }
    if (QUALITY.bloom) {
      // only what is brighter than white glows: lamps, fire, sparks
      // a quarter of the resolution is plenty for a glow, and a sixteenth of the work of full
      const glow = bloom(color, 0.3, 0.4, 1.0) as N;
      glow.setResolutionScale(0.25);
      out = out.add(glow);
    }
    // a gentle darkening into the corners
    const v = length((screenUV as N).sub(0.5).mul(vec2(1.0, 0.85)));
    out = vec4(out.rgb.mul(float(1).sub(max(v.sub(0.42), 0).mul(0.55))), 1);
    this.pipeline = new THREE.RenderPipeline(this.renderer, out);
  }

  /** resolution as a share of the most this quality level allows (Auto lowers it when frames run slow) */
  private scale = 1;
  private pixelRatio() {
    return Math.max(0.5, Math.min(devicePixelRatio, QUALITY.maxPixelRatio) * this.scale);
  }
  setScale(scale: number) {
    if (Math.abs(scale - this.scale) < 0.01) return;
    this.scale = scale;
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.setSize(innerWidth, innerHeight);
  }

  resize() {
    this.renderer.setSize(innerWidth, innerHeight);
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
  }

  render() {
    // with neither blur nor glow there's nothing to finish, so draw straight to the screen and skip a whole copy
    if (!QUALITY.tiltShift && !QUALITY.bloom) this.renderer.render(this.scene, this.camera);
    else this.pipeline.render();
  }
}
