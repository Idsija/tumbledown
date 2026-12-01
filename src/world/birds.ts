// Little flocks of birds that sit in the grass by the road, peck about, and burst up and away when a car comes
// close, flapping, then circle off and settle somewhere quieter.

import * as THREE from 'three/webgpu';
import { smoothstep, uniformArray, instanceIndex, positionLocal, sin, time, abs, vec3, color, mix, float, clamp } from 'three/tsl';
import { ToonMaterial } from '../render/lighting';
import type { Terrain } from './terrain';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

interface Bird {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  heading: number;
  flock: number;
  flying: boolean;
  t: number;
  hop: number;
  phase: number;
  tx: number;
  tz: number;
}

export class Birds {
  readonly mesh: THREE.InstancedMesh;
  private birds: Bird[] = [];
  private flap: THREE.Vector2[];
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();

  constructor(
    private terrain: Terrain,
    private spots: { x: number; z: number }[],
    perFlock = 7,
  ) {
    // body, head and two wings
    const P = [
      // body (a little diamond, nose +z)
      0, 0, 0.28, 0.09, 0, 0, 0, 0.08, 0, -0.09, 0, 0, 0, 0, -0.3, 0, 0.06, -0.05,
      // wings
      0.05, 0.03, 0.06, 0.55, 0.03, -0.05, 0.05, 0.03, -0.1, -0.05, 0.03, 0.06, -0.55, 0.03, -0.05, -0.05, 0.03, -0.1,
    ];
    const idx = [0, 1, 2, 0, 2, 3, 1, 4, 2, 3, 2, 4, 2, 4, 5, 6, 7, 8, 9, 11, 10];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const count = spots.length * perFlock;
    // per bird: how hard it flaps (0..1) and its own phase, in a small uniform array read by instance
    this.flap = Array.from({ length: count }, () => new THREE.Vector2());
    const mat = new ToonMaterial({ side: THREE.DoubleSide });
    const f = (uniformArray(this.flap, 'vec2') as N).element(instanceIndex);
    const p = positionLocal as N;
    // how much of a wing a point is, from how far out it sits (a custom vertex attribute on an instanced mesh got
    // mixed up with the instance data on the WebGL path and threw wing tips across the sky)
    const wing = smoothstep(0.1, 0.5, abs(p.x));
    const beat = sin(time.mul(22).add(f.y)).mul(clamp(f.x, 0, 1));
    mat.positionNode = vec3(p.x, p.y.add(beat.mul(abs(p.x)).mul(1.1).mul(wing)), p.z);
    mat.colorNode = mix(color(0xfdf6ee), color(0x8d8aa6), wing.mul(0.4).add(float(0))) as N;
    this.mesh = new THREE.InstancedMesh(geo, mat, count);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    let r = 31337;
    const rnd = () => ((r = (r * 16807) % 2147483647) - 1) / 2147483646;
    spots.forEach((s, fi) => {
      for (let i = 0; i < perFlock; i++) {
        const x = s.x + (rnd() - 0.5) * 6,
          z = s.z + (rnd() - 0.5) * 6;
        this.birds.push({ x, y: terrain.heightAt(x, z), z, vx: 0, vy: 0, vz: 0, heading: rnd() * 6.28, flock: fi, flying: false, t: rnd() * 3, hop: 0, phase: rnd() * 6.28, tx: x, tz: z });
      }
    });
  }

  update(dt: number, cars: { x: number; z: number; speed: number }[]) {
    // a flock takes off together when a car comes near
    const scared = new Set<number>();
    for (const b of this.birds) {
      if (b.flying) continue;
      for (const c of cars) {
        const d = Math.hypot(b.x - c.x, b.z - c.z);
        if (d < 13 + c.speed * 0.25) scared.add(b.flock);
      }
    }
    this.birds.forEach((b, i) => {
      if (!b.flying && scared.has(b.flock)) {
        // up and away from the nearest car
        let ax = 0,
          az = 0;
        for (const c of cars) {
          const dx = b.x - c.x,
            dz = b.z - c.z,
            l = Math.hypot(dx, dz) || 1;
          ax += dx / l;
          az += dz / l;
        }
        const l = Math.hypot(ax, az) || 1;
        b.flying = true;
        b.t = 0;
        b.vx = (ax / l) * (6 + Math.random() * 3) + (Math.random() - 0.5) * 3;
        b.vz = (az / l) * (6 + Math.random() * 3) + (Math.random() - 0.5) * 3;
        b.vy = 5 + Math.random() * 3;
        // somewhere else to land, well away
        const s = this.spots[(b.flock + 1 + Math.floor(Math.random() * (this.spots.length - 1))) % this.spots.length];
        b.tx = s.x + (Math.random() - 0.5) * 7;
        b.tz = s.z + (Math.random() - 0.5) * 7;
      }
      const ground = this.terrain.heightAt(b.x, b.z);
      if (b.flying) {
        b.t += dt;
        // climb, then glide toward the new spot, then drop onto it
        const dx = b.tx - b.x,
          dz = b.tz - b.z,
          dist = Math.hypot(dx, dz);
        const cruise = ground + Math.min(14, 4 + dist * 0.35);
        const want = b.t < 1.2 ? 1 : 0;
        const steer = Math.min(1, dt * 1.6);
        const speed = 9;
        b.vx += ((dx / (dist || 1)) * speed - b.vx) * steer * (1 - want * 0.7);
        b.vz += ((dz / (dist || 1)) * speed - b.vz) * steer * (1 - want * 0.7);
        b.vy += ((cruise - b.y) * 1.2 - b.vy) * steer;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.z += b.vz * dt;
        b.heading = Math.atan2(b.vx, b.vz);
        if (dist < 1.2 && b.y < ground + 1.5 && b.t > 2) {
          b.flying = false;
          b.y = ground;
          b.t = Math.random() * 3;
        }
        if (dist < 6) b.vy -= 6 * dt;
      } else {
        // pecking and the odd hop
        b.t -= dt;
        if (b.t < 0) {
          b.t = 0.6 + Math.random() * 2.5;
          b.hop = 0.25;
          b.heading += (Math.random() - 0.5) * 2;
          b.x += Math.sin(b.heading) * 0.3;
          b.z += Math.cos(b.heading) * 0.3;
        }
        b.hop = Math.max(0, b.hop - dt);
        b.y = ground + 0.05 + Math.sin((b.hop / 0.25) * Math.PI) * 0.18 + 0.5; // standing on the grass tops
      }
      const flapAmt = b.flying ? (b.vy > 0.5 || b.t < 1.5 ? 1 : 0.35) : 0;
      this.flap[i].set(flapAmt, b.phase);
      const pitch = b.flying ? -Math.atan2(b.vy, Math.hypot(b.vx, b.vz)) * 0.6 : Math.sin(b.t * 9) * 0.3;
      this.e.set(pitch, b.heading, 0, 'YXZ');
      this.q.setFromEuler(this.e);
      const s = 0.75;
      this.m.compose(new THREE.Vector3(b.x, b.y, b.z), this.q, new THREE.Vector3(s, s, s));
      this.mesh.setMatrixAt(i, this.m);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
