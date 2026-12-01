// A simple driver: aims at a point ahead on the road, slows for bends. Used by the tests now and the computer
// opponents later.

import type { Car } from '../car/car';
import type { Track } from '../track/track';
import { emptyControls, type Controls } from '../controls';

export interface DriverStyle {
  /** how far ahead it aims, seconds of travel (plus a fixed few metres) */
  look: number;
  /** how hard it corners: higher brakes later */
  nerve: number;
  /** offset from the middle of the road, metres to the right */
  line: number;
}

export const DEFAULT_DRIVER: DriverStyle = { look: 0.55, nerve: 1, line: 0 };

export function autopilot(car: Car, track: Track, style: DriverStyle = DEFAULT_DRIVER): Controls {
  const c = emptyControls();
  const p = car.body.translation();
  const near = track.nearest(p.x, p.z, 60);
  if (!near) return c;
  const speed = Math.max(0, car.forwardSpeed);
  const ahead = Math.round(6 + speed * style.look);
  const s = track.sample(near.i + ahead);
  const tx = s.x + s.rx * style.line,
    tz = s.z + s.rz * style.line;
  // heading of the car and the angle to the target, in the ground plane
  const q = car.body.rotation();
  // forward = rotate (0,0,1) by q
  const fx = 2 * (q.x * q.z + q.w * q.y),
    fz = 1 - 2 * (q.x * q.x + q.y * q.y);
  const dx = tx - p.x,
    dz = tz - p.z;
  // with y up and the nose along (fx, fz), the right-hand side is (-fz, fx); positive when the target is to the right
  const side = (-dx * fz + dz * fx) / Math.max(1, Math.hypot(dx, dz));
  const fwd = (dx * fx + dz * fz) / Math.max(1, Math.hypot(dx, dz));
  let steer = Math.atan2(side, fwd) * 2.2;
  steer = Math.max(-1, Math.min(1, steer));
  c.steer = steer;
  // how sharp is the road over the next stretch? slow down to a speed that holds it
  let kMax = 0;
  for (let k = 4; k < 10 + speed * 1.4; k += 3) kMax = Math.max(kMax, Math.abs(track.sample(near.i + k).k));
  const grip = 1.5 * 19 * style.nerve; // roughly mu * g
  const vMax = kMax > 1e-4 ? Math.sqrt(grip / kMax) : 99;
  if (speed > vMax + 2) {
    c.brake = Math.min(1, (speed - vMax) / 6);
  } else c.throttle = speed > vMax ? 0.3 : 1;
  if (Math.abs(car.slideAngle) > 0.5) c.throttle = Math.min(c.throttle, 0.4);
  return c;
}
