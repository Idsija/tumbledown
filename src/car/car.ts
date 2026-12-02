// A car in the physics world: one rigid body (Rapier) held up by four ray-cast springs, with tyre forces worked out
// per wheel. Rapier does the body, the collisions and the tumbling; this file decides how the tyres grip.
//
// The tyre model, per wheel on the ground:
//  - the spring pushes the body up by how far it is squeezed, plus damping;
//  - the slip angle (how far the wheel's path is off where it points) gives a sideways force that rises to a peak
//    and then falls away a little, so once a car is sliding it keeps sliding until you catch it: that is the drift;
//  - drive and brakes push along the wheel;
//  - both are capped together by grip times the load on that wheel (the friction circle), so full throttle in a
//    bend steals sideways grip from the rear wheels and the tail steps out.

import { RAPIER, GROUP, groups } from '../physics';
import type { Controls } from '../controls';

export interface CarSpec {
  name: string;
  mass: number;
  /** chassis box half extents, metres */
  hx: number;
  hy: number;
  hz: number;
  /** centre of mass below the middle of the box, metres */
  comDrop: number;
  /** wheel mounts: x to the side, z forward (front wheels have z > 0), at height attachY */
  wheelX: number;
  wheelFront: number;
  wheelRear: number;
  attachY: number;
  /** suspension travel and wheel radius */
  rest: number;
  radius: number;
  spring: number;
  damp: number;
  rebound: number;
  /** steering lock at a standstill and at top speed, radians; how fast the wheels turn, rad/s */
  steerLock: number;
  steerLockFast: number;
  steerRate: number;
  /** how much the front wheels point along a slide by themselves (0..1) */
  countersteer: number;
  engine: number;
  topSpeed: number;
  reverseSpeed: number;
  brake: number;
  /** tyre friction */
  mu: number;
  gripFront: number;
  gripRear: number;
  /** slip angle of peak grip, radians, and how much grip is lost past it (0..1) */
  peakSlip: number;
  slideDrop: number;
  /** rear sideways grip while the handbrake is on (0..1) */
  handbrakeGrip: number;
  /** pushes the car down with speed squared */
  downforce: number;
  drag: number;
  /** in the air: how hard the car levels itself and how much you can turn it */
  airLevel: number;
  airYaw: number;
  /** fastest spin on the ground, rad/s */
  maxYaw: number;
  /** slides wider than this (radians) are turned back */
  maxSlide: number;
  /** how quickly a slide under throttle is pulled round to the nose, 1/s */
  driftPull: number;
}

export const DEFAULT_CAR: CarSpec = {
  name: 'Roadster',
  mass: 1100,
  hx: 0.92,
  hy: 0.34,
  hz: 1.95,
  comDrop: 0.32,
  wheelX: 0.86,
  wheelFront: 1.3,
  wheelRear: -1.25,
  attachY: -0.12,
  rest: 0.42,
  radius: 0.4,
  spring: 34000,
  damp: 2300,
  rebound: 3200,
  steerLock: 0.62,
  steerLockFast: 0.2,
  steerRate: 4.2,
  countersteer: 0.6,
  engine: 16500,
  topSpeed: 33,
  reverseSpeed: 11,
  brake: 16000,
  mu: 1.55,
  gripFront: 1.0,
  gripRear: 0.9,
  peakSlip: 0.17,
  slideDrop: 0.36,
  handbrakeGrip: 0.5,
  downforce: 2.2,
  drag: 0.42,
  airLevel: 2600,
  airYaw: 1400,
  maxYaw: 3.3,
  maxSlide: 0.75,
  driftPull: 1.4,
};

export interface Wheel {
  /** mount, local */
  lx: number;
  lz: number;
  front: boolean;
  driven: boolean;
  comp: number;
  grounded: boolean;
  /** world contact point and ground normal, valid when grounded */
  px: number;
  py: number;
  pz: number;
  nx: number;
  ny: number;
  nz: number;
  load: number;
  /** spin angle for drawing, radians */
  spin: number;
  spinRate: number;
  /** 0..1: how much this tyre is sliding (for smoke and marks) */
  slip: number;
  /** distance from the mount down to the wheel centre, for drawing */
  drop: number;
}

type V3 = { x: number; y: number; z: number };
const v3 = (x = 0, y = 0, z = 0): V3 => ({ x, y, z });

function rotate(q: { x: number; y: number; z: number; w: number }, v: V3, out: V3) {
  // v' = q v q*
  const { x, y, z, w } = q;
  const ix = w * v.x + y * v.z - z * v.y,
    iy = w * v.y + z * v.x - x * v.z,
    iz = w * v.z + x * v.y - y * v.x,
    iw = -x * v.x - y * v.y - z * v.z;
  out.x = ix * w + iw * -x + iy * -z - iz * -y;
  out.y = iy * w + iw * -y + iz * -x - ix * -z;
  out.z = iz * w + iw * -z + ix * -y - iy * -x;
  return out;
}
const dot = (a: V3, b: V3) => a.x * b.x + a.y * b.y + a.z * b.z;
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export class Car {
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  readonly wheels: Wheel[] = [];
  steer = 0;
  throttle = 0;
  braking = 0;
  handbrake = false;
  grounded = 0;
  /** seconds spent upside down or stuck on its side */
  flipT = 0;
  airT = 0;
  /** last landing: how hard, m/s downward, for the camera and sound */
  landing = 0;
  /** set only on the step the car lands: how hard, m/s */
  justLanded = 0;
  /** previous and current pose, for drawing between physics steps */
  prev = { p: v3(), q: { x: 0, y: 0, z: 0, w: 1 } };
  curr = { p: v3(), q: { x: 0, y: 0, z: 0, w: 1 } };
  speed = 0;
  forwardSpeed = 0;
  /** tyre grip as a share of normal (oil on the road lowers it) */
  gripScale = 1;
  /** extra engine and top speed as a share (a ram charge raises it) */
  boost = 0;
  /** share of the top speed this driver reaches (a computer driver's handicap; 1 for people) */
  pace = 1;
  /** how far the body is sliding sideways, radians (0 when gripping) */
  slideAngle = 0;

  private ax = v3();
  private ay = v3();
  private az = v3();
  private tmp = v3();
  private ray: RAPIER.Ray;

  constructor(
    private world: RAPIER.World,
    readonly spec: CarSpec,
    x: number,
    y: number,
    z: number,
    heading: number,
  ) {
    const q = { x: 0, y: Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2) };
    const bd = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(x, y, z)
      .setRotation(q)
      .setLinearDamping(0.02)
      .setAngularDamping(0.4)
      .setCcdEnabled(true)
      .setCanSleep(false);
    this.body = world.createRigidBody(bd);
    const s = spec;
    // the inertia of a solid box, with the roll a little heavier so the car doesn't tip at a breath
    const w = s.hx * 2,
      h = s.hy * 2,
      l = s.hz * 2,
      m = s.mass;
    const inertia = { x: (m / 12) * (h * h + l * l), y: (m / 12) * (w * w + l * l) * 1.1, z: (m / 12) * (w * w + h * h) * 1.6 };
    const cd = RAPIER.ColliderDesc.roundCuboid(s.hx - 0.12, s.hy - 0.12, s.hz - 0.12, 0.12)
      .setMassProperties(m, { x: 0, y: -s.comDrop, z: 0 }, inertia, { x: 0, y: 0, z: 0, w: 1 })
      .setFriction(0.35)
      .setRestitution(0.25)
      .setCollisionGroups(groups(GROUP.car, 0xffff));
    this.collider = world.createCollider(cd, this.body);
    for (const [lx, lz, front] of [
      [-s.wheelX, s.wheelFront, true],
      [s.wheelX, s.wheelFront, true],
      [-s.wheelX, s.wheelRear, false],
      [s.wheelX, s.wheelRear, false],
    ] as [number, number, boolean][]) {
      this.wheels.push({ lx, lz, front, driven: !front, comp: 0, grounded: false, px: 0, py: 0, pz: 0, nx: 0, ny: 1, nz: 0, load: 0, spin: 0, spinRate: 0, slip: 0, drop: s.rest });
    }
    this.ray = new RAPIER.Ray(v3(), v3());
    this.snapshot();
    this.snapshot();
  }

  snapshot() {
    const t = this.body.translation(),
      r = this.body.rotation();
    this.prev.p = { ...this.curr.p };
    this.prev.q = { ...this.curr.q };
    this.curr.p = { x: t.x, y: t.y, z: t.z };
    this.curr.q = { x: r.x, y: r.y, z: r.z, w: r.w };
  }

  place(x: number, y: number, z: number, heading: number) {
    this.body.setTranslation({ x, y, z }, true);
    this.body.setRotation({ x: 0, y: Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2) }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.steer = 0;
    this.flipT = 0;
    for (const w of this.wheels) {
      w.comp = 0;
      w.spinRate = 0;
    }
    this.snapshot();
    this.snapshot();
  }

  /** One fixed physics step of the car's own forces. Call before world.step(). */
  update(dt: number, c: Controls) {
    const s = this.spec,
      body = this.body;
    const t = body.translation(),
      q = body.rotation();
    // the car's nose is local +z and its roof +y, so its right-hand side is local -x
    const right = rotate(q, { x: -1, y: 0, z: 0 }, this.ax),
      up = rotate(q, { x: 0, y: 1, z: 0 }, this.ay),
      fwd = rotate(q, { x: 0, y: 0, z: 1 }, this.az);
    const vel = body.linvel();
    this.speed = Math.hypot(vel.x, vel.y, vel.z);
    const vf = dot(vel, fwd),
      vr = dot(vel, right);
    this.forwardSpeed = vf;
    this.slideAngle = this.speed > 3 ? Math.atan2(vr, Math.abs(vf)) : 0;

    // ---- the driver's hands and feet ----
    // brake means reverse once the car has stopped or is already rolling back
    let throttle = c.throttle,
      brake = c.brake,
      reverse = 0;
    if (brake > 0 && vf < 1.5 && throttle === 0) {
      reverse = brake;
      brake = 0;
    }
    this.throttle = throttle;
    this.braking = brake;
    this.handbrake = c.handbrake;
    const fast = smooth(4, s.topSpeed, Math.abs(vf));
    let target = c.steer * (s.steerLock + (s.steerLockFast - s.steerLock) * fast);
    // the front wheels follow a slide by themselves (part of the way): letting go of the stick straightens the car
    // out of a drift instead of spinning it
    if (this.speed > 4 && vf > 0) target += this.slideAngle * s.countersteer;
    target = Math.max(-0.85, Math.min(0.85, target));
    const ds = s.steerRate * dt * (Math.sign(target) !== Math.sign(this.steer) ? 1.6 : 1);
    this.steer += Math.max(-ds, Math.min(ds, target - this.steer));

    // ---- the wheels ----
    let grounded = 0;
    const reach = s.rest + s.radius;
    const sinS = Math.sin(this.steer),
      cosS = Math.cos(this.steer);
    const driven = this.wheels.filter((w) => w.driven).length;
    for (const w of this.wheels) {
      // where the mount is in the world
      rotate(q, { x: w.lx, y: s.attachY, z: w.lz }, this.tmp);
      const ox = t.x + this.tmp.x,
        oy = t.y + this.tmp.y,
        oz = t.z + this.tmp.z;
      this.ray.origin = { x: ox, y: oy, z: oz };
      this.ray.dir = { x: -up.x, y: -up.y, z: -up.z };
      const hit = this.world.castRayAndGetNormal(this.ray, reach, true, undefined, undefined, undefined, body);
      if (!hit) {
        w.grounded = false;
        w.load = 0;
        w.comp = Math.max(0, w.comp - dt * 3);
        w.drop = Math.min(s.rest, w.drop + dt * 4);
        w.slip = 0;
        // free wheels coast down, driven ones spin up under throttle
        w.spinRate += ((w.driven ? throttle * 60 : 0) - w.spinRate * 0.8) * dt;
        w.spin += w.spinRate * dt;
        continue;
      }
      grounded++;
      w.grounded = true;
      const dist = hit.timeOfImpact;
      const comp = reach - dist;
      const compVel = (comp - w.comp) / dt;
      w.comp = comp;
      w.drop = Math.max(0, dist - s.radius);
      let F = s.spring * comp + (compVel > 0 ? s.damp : s.rebound) * compVel;
      // bump stop: the last fifth of the travel gets much stiffer, so a big landing bottoms out with a thud
      const stop = s.rest * 0.8;
      if (comp > stop) F += (comp - stop) * s.spring * 5;
      F = Math.max(0, Math.min(F, s.mass * 40));
      w.load = F;
      w.px = ox - up.x * dist;
      w.py = oy - up.y * dist;
      w.pz = oz - up.z * dist;
      w.nx = hit.normal.x;
      w.ny = hit.normal.y;
      w.nz = hit.normal.z;
      body.applyImpulseAtPoint({ x: up.x * F * dt, y: up.y * F * dt, z: up.z * F * dt }, { x: ox, y: oy, z: oz }, true);

      // the direction this wheel rolls, flat on the ground
      let fx = fwd.x,
        fy = fwd.y,
        fz = fwd.z;
      if (w.front) {
        fx = fwd.x * cosS + right.x * sinS;
        fy = fwd.y * cosS + right.y * sinS;
        fz = fwd.z * cosS + right.z * sinS;
      }
      const n = hit.normal;
      const fn = fx * n.x + fy * n.y + fz * n.z;
      fx -= n.x * fn;
      fy -= n.y * fn;
      fz -= n.z * fn;
      const fl = Math.hypot(fx, fy, fz) || 1;
      fx /= fl;
      fy /= fl;
      fz /= fl;
      // sideways = normal x forward
      const sx = n.y * fz - n.z * fy,
        sy = n.z * fx - n.x * fz,
        sz = n.x * fy - n.y * fx;
      const pv = body.velocityAtPoint({ x: w.px, y: w.py, z: w.pz });
      const wf = pv.x * fx + pv.y * fy + pv.z * fz,
        ws = pv.x * sx + pv.y * sy + pv.z * sz;

      // sideways grip from the slip angle
      const alpha = Math.atan(ws / Math.max(Math.abs(wf), 6));
      const xs = alpha / s.peakSlip;
      const ax = Math.abs(xs);
      const curve = ax < 1 ? xs * (2 - ax) : Math.sign(xs) * (1 - s.slideDrop * smooth(1, 3.5, ax));
      let grip = (w.front ? s.gripFront : s.gripRear) * this.gripScale;
      if (!w.front && c.handbrake) grip *= s.handbrakeGrip;
      let Fs = -curve * s.mu * grip * F;

      // along the wheel: drive, brakes, rolling resistance
      let Fx = 0;
      if (w.driven) {
        const r = vf / (s.topSpeed * this.pace * (1 + this.boost * 0.4));
        const pull = r < 0 ? 1 : Math.max(0, 1 - Math.pow(r, 3));
        Fx += (Math.max(throttle, this.boost > 0 ? 1 : 0) * s.engine * (1 + this.boost) * pull) / driven;
        if (reverse > 0) {
          const rr = -vf / s.reverseSpeed;
          Fx -= ((reverse * s.engine * 0.7) / driven) * Math.max(0, 1 - rr * rr);
        }
      }
      if (brake > 0) Fx -= Math.sign(wf) * Math.min((brake * s.brake) / 4, (Math.abs(wf) * s.mass) / 4 / dt);
      if (!w.front && c.handbrake) Fx -= Math.sign(wf) * Math.min(s.mu * F * 0.5, (Math.abs(wf) * s.mass) / 4 / dt);
      Fx -= wf * 10;

      // the friction circle: one budget for both directions. The rear gets a little more while it grips fully and
      // less with the handbrake on, so the handbrake (not plain throttle) is what kicks the tail out
      const cap = s.mu * F * (w.front ? 1 : c.handbrake ? 0.8 : 1.05) * Math.max(0.2, this.gripScale);
      const L = Math.hypot(Fx, Fs);
      let over = 0;
      if (L > cap) {
        over = L / cap - 1;
        const k = cap / L;
        Fx *= k;
        Fs *= k;
      }
      w.slip = Math.min(1, smooth(0.9, 2.2, ax) + smooth(0, 0.4, over));
      body.applyImpulseAtPoint({ x: (fx * Fx + sx * Fs) * dt, y: (fy * Fx + sy * Fs) * dt, z: (fz * Fx + sz * Fs) * dt }, { x: w.px, y: w.py, z: w.pz }, true);
      // the wheel's spin for drawing: rolling, plus wheelspin when the drive is over the limit
      const roll = wf / s.radius;
      w.spinRate = roll + (w.driven && over > 0 && throttle > 0 ? 18 * Math.min(1, over) : 0) * Math.sign(vf || 1);
      if (!w.front && c.handbrake && Math.abs(wf) > 2) w.spinRate *= 0.15;
      w.spin += w.spinRate * dt;
    }
    this.grounded = grounded;

    // ---- air and road ----
    const sp = this.speed;
    body.applyImpulse({ x: -vel.x * sp * s.drag * dt, y: -vel.y * sp * s.drag * dt, z: -vel.z * sp * s.drag * dt }, true);
    if (grounded >= 3) {
      const d = s.downforce * vf * vf * dt;
      body.applyImpulse({ x: -up.x * d, y: -up.y * d, z: -up.z * d }, true);
    }
    if (grounded === 0) {
      this.airT += dt;
      // a light hand levels the car in the air so most jumps land on the wheels, and the stick turns it a little
      const av = body.angvel();
      // axis to turn "up" toward the sky: up x worldUp = (-up.z, 0, up.x)... with y up: (up.y*0 - up.z*1, ..)
      const lx = -up.z,
        lz = up.x;
      const k = s.airLevel * Math.min(1, this.airT * 2) * (up.y > 0 ? 1 : 0.3);
      const damp = s.airLevel * 0.25;
      body.applyTorqueImpulse(
        { x: (lx * k - av.x * damp) * dt, y: (c.steer * -s.airYaw - av.y * damp * 0.5) * dt, z: (lz * k - av.z * damp) * dt },
        true,
      );
    } else {
      this.justLanded = 0;
      if (this.airT > 0.25) {
        this.landing = Math.max(this.landing, Math.abs(vel.y));
        this.justLanded = Math.abs(vel.y);
      }
      this.airT = 0;
    }

    // ---- a limit on how fast the car can spin about its own up axis on the ground: a big slide stays a slide
    // instead of a spin, unless something hits it ----
    if (grounded >= 2) {
      const av = body.angvel();
      const yawRate = av.x * up.x + av.y * up.y + av.z * up.z;
      const over = Math.abs(yawRate) - s.maxYaw;
      if (over > 0) {
        const I = (s.mass / 12) * ((s.hx * 2) ** 2 + (s.hz * 2) ** 2);
        const k = -Math.sign(yawRate) * over * I * 0.5;
        body.applyTorqueImpulse({ x: up.x * k, y: up.y * k, z: up.z * k }, true);
      }
    }

    // ---- drift assist: a slide past maxSlide is turned back toward the direction of travel, and with the
    // throttle down a slide keeps its speed and is pulled round toward the nose. Without this a big slide only
    // ever ends in a spin and a stop; with it, it is a drift ----
    if (grounded >= 3 && sp > 5) {
      const slide = this.slideAngle;
      const excess = Math.abs(slide) - s.maxSlide;
      const I = (s.mass / 12) * ((s.hx * 2) ** 2 + (s.hz * 2) ** 2);
      if (excess > 0) {
        const k = Math.sign(slide) * excess * I * 6 * dt;
        body.applyTorqueImpulse({ x: up.x * k, y: up.y * k, z: up.z * k }, true);
      }
      if (throttle > 0 && Math.abs(slide) > 0.08 && vf > 2) {
        // horizontal velocity and the nose's horizontal direction
        const hx = fwd.x,
          hz = fwd.z,
          hl = Math.hypot(hx, hz) || 1;
        const vh = Math.hypot(vel.x, vel.z);
        const a = Math.min(1, s.driftPull * throttle * dt);
        const dvx = ((hx / hl) * vh - vel.x) * a,
          dvz = ((hz / hl) * vh - vel.z) * a;
        body.applyImpulse({ x: dvx * s.mass, y: 0, z: dvz * s.mass }, true);
      }
    }

    // ---- on its roof or its side: after a moment, roll it back onto its wheels ----
    // the reset button does the same at once, but only for a car that is stuck (on its side or roof, or barely
    // moving and tipped over), so it can't be used to hop out of trouble
    const stuck = up.y < 0.35 || (up.y < 0.7 && sp < 3);
    if (stuck && sp < 5) {
      this.flipT += dt;
      if (c.reset && this.flipT >= 0) this.flipT = 1;
      if (this.flipT > 0.8) {
        // a hop and a roll toward upright, around the car's own long axis
        const side = Math.sign(dot(up, { x: right.x, y: 0, z: right.z }) || 1);
        body.applyImpulse({ x: 0, y: s.mass * 6.5, z: 0 }, true);
        body.applyTorqueImpulse({ x: fwd.x * side * s.mass * 3.2, y: 0, z: fwd.z * side * s.mass * 3.2 }, true);
        this.flipT = -0.6;
      }
    } else if (this.flipT > 0) this.flipT = Math.max(0, this.flipT - dt * 2);
  }
}
