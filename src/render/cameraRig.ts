// The camera: a long lens from high up, like looking down at a model railway. It frames a point a little ahead of
// the cars and turns slowly with the road (never with the car itself, so a spin doesn't spin the world).

import * as THREE from 'three/webgpu';
import type { Track } from '../track/track';
import { sun } from './lighting';

const DEG = Math.PI / 180;

export const CAM = {
  fov: 24,
  /** degrees above the ground */
  tilt: 42,
  /** distance from the framed point, metres, at rest and at top speed */
  dist: 70,
  distFast: 90,
  /** seconds of travel the frame looks ahead */
  lead: 0.45,
  /** how quickly it turns with the road, 1/s */
  turn: 1.1,
};

export const SUN = {
  /** where the sun stands: degrees above the horizon and compass bearing */
  elevation: 48,
  azimuth: 215,
};

export class CameraRig {
  yaw = 0;
  private target = new THREE.Vector3();
  /** the point the camera frames */
  get focus() {
    return this.target;
  }
  private dist = CAM.dist;
  private shake = 0;
  /** closes the camera in (below 1) when a round drags on */
  zoom = 1;

  constructor(
    private camera: THREE.PerspectiveCamera,
    private track: Track,
  ) {
    camera.fov = CAM.fov;
    camera.updateProjectionMatrix();
  }

  /** Jump straight to framing a point, facing along the road there. */
  snap(x: number, y: number, z: number) {
    const near = this.track.nearest(x, z, 60);
    if (near) {
      const s = this.track.sample(near.i);
      this.yaw = Math.atan2(s.tx, s.tz);
    }
    this.target.set(x, y, z);
  }

  bump(amount: number) {
    this.shake = Math.min(1.2, this.shake + amount);
  }

  update(dt: number, x: number, y: number, z: number, vx: number, vz: number, speed: number) {
    // look ahead along the road from the nearest point, so the frame leans into the next bend
    const near = this.track.nearest(x, z, 60);
    let ax = x + vx * CAM.lead,
      az = z + vz * CAM.lead;
    if (near) {
      let tx = 0,
        tz = 0;
      for (let k = 0; k <= 24; k += 4) {
        const s = this.track.sample(near.i + k);
        tx += s.tx;
        tz += s.tz;
      }
      const want = Math.atan2(tx, tz);
      let d = want - this.yaw;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      this.yaw += d * (1 - Math.exp(-CAM.turn * dt));
      // frame a point ahead along the road, more of it at speed
      const ahead = this.track.sample(near.i + Math.round(speed * CAM.lead * 1.2));
      ax = x * 0.5 + (ahead.x + (x - this.track.sample(near.i).x)) * 0.5;
      az = z * 0.5 + (ahead.z + (z - this.track.sample(near.i).z)) * 0.5;
    }
    const k = 1 - Math.exp(-4 * dt);
    this.target.x += (ax - this.target.x) * k;
    this.target.z += (az - this.target.z) * k;
    this.target.y += (y - this.target.y) * (1 - Math.exp(-2.5 * dt));
    const wantDist = (CAM.dist + (CAM.distFast - CAM.dist) * Math.min(1, speed / 32)) * this.zoom;
    this.dist += (wantDist - this.dist) * (1 - Math.exp(-1.2 * dt));
    this.place(dt);
  }

  /** where the camera stands, as numbers another player's game can copy: framed point, turn and distance */
  state() {
    return [this.target.x, this.target.y, this.target.z, this.yaw, this.dist];
  }

  /** Stand where another game's camera stands (online, the host's), with this game's own shake. */
  show(dt: number, s: number[]) {
    this.target.set(s[0], s[1], s[2]);
    this.yaw = s[3];
    this.dist = s[4];
    this.place(dt);
  }

  private place(dt: number) {
    const tilt = CAM.tilt * DEG;
    const h = this.dist * Math.sin(tilt),
      back = this.dist * Math.cos(tilt);
    this.shake *= Math.exp(-6 * dt);
    const j = this.shake * 0.35;
    const sx = (Math.random() - 0.5) * j,
      sz = (Math.random() - 0.5) * j;
    this.camera.position.set(this.target.x - Math.sin(this.yaw) * back + sx, this.target.y + h, this.target.z - Math.cos(this.yaw) * back + sz);
    this.camera.lookAt(this.target.x + sx, this.target.y, this.target.z + sz);

    // the sun's shadow box follows the frame
    const el = SUN.elevation * DEG,
      az2 = SUN.azimuth * DEG;
    const L = 120;
    sun.position.set(this.target.x + Math.sin(az2) * Math.cos(el) * L, this.target.y + Math.sin(el) * L, this.target.z + Math.cos(az2) * Math.cos(el) * L);
    sun.target.position.copy(this.target);
    sun.target.updateMatrixWorld();
    const r = this.dist * 0.62;
    const cam = sun.shadow.camera;
    if (cam.right !== r) {
      cam.left = -r;
      cam.right = r;
      cam.top = r;
      cam.bottom = -r;
      cam.near = 10;
      cam.far = 260;
      cam.updateProjectionMatrix();
    }
  }
}
