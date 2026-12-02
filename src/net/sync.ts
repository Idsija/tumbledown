// Online, the host's game is the real one: it drives the physics, the rules and the weapons, and thirty times a
// second sends a snapshot of what is where. Each guest draws the game from those snapshots, a tenth of a second
// behind so it always has two to blend between, and sends back its player's controls.

import type { Match, MatchState } from '../game/match';
import type { Weapons, WeaponState } from '../game/weapons';
import type { CameraRig } from '../render/cameraRig';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { Controls } from '../controls';

const STATES: MatchState[] = ['attract', 'countdown', 'race', 'roundOver', 'matchOver'];
/** numbers to a millimetre, so a snapshot stays small */
const round = (_k: string, v: unknown) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v);

/** one car in a snapshot */
type CarSnap = number[];
export interface Snap {
  /** host's clock, seconds */
  t: number;
  m: number[];
  c: CarSnap[];
  cam: number[];
  b: number[];
  w: WeaponState;
  e: unknown[][];
}

/** what a guest learns from each car: [alive, points, human, progress, x, y, z, qx, qy, qz, qw, vx, vz, speed,
 * steer, braking, handbrake, slide, drop0..drop3] */
const C = { alive: 0, points: 1, human: 2, progress: 3, x: 4, qx: 7, vx: 11, vz: 12, speed: 13, steer: 14, braking: 15, hb: 16, slide: 17, drop: 18 };

export function makeSnap(t: number, match: Match, weapons: Weapons, rig: CameraRig, bales: RAPIER.RigidBody[], events: unknown[][]) {
  const c = match.racers.map((r) => {
    const car = r.car,
      b = car.body;
    const p = b.translation(),
      q = b.rotation(),
      v = b.linvel();
    let slide = 0;
    for (const w of car.wheels) if (w.grounded) slide = Math.max(slide, w.slip);
    return [r.alive ? 1 : 0, r.points, r.human, r.progress, p.x, p.y, p.z, q.x, q.y, q.z, q.w, v.x, v.z, car.speed, car.steer, car.braking > 0 ? 1 : 0, car.handbrake ? 1 : 0, slide, ...car.wheels.map((w) => w.drop)];
  });
  const b: number[] = [];
  for (const body of bales) {
    const p = body.translation(),
      q = body.rotation();
    b.push(p.x, p.y, p.z, q.x, q.y, q.z, q.w);
  }
  const m = [STATES.indexOf(match.state), match.t, match.round, match.squeeze, match.humans, match.roundWinner?.id ?? -1, match.matchWinner?.id ?? -1, match.dangerId, match.danger, ...match.awards];
  return JSON.stringify({ t, m, c, cam: rig.state(), b, w: weapons.state, e: events } satisfies Snap, round);
}

/** controls as five numbers */
export const packControls = (c: Controls) => [Math.round(c.throttle * 100) / 100, Math.round(c.brake * 100) / 100, Math.round(c.steer * 100) / 100, c.handbrake ? 1 : 0, c.fire ? 1 : 0, c.reset ? 1 : 0];
export const unpackControls = (a: number[]): Controls => ({ throttle: +a[0] || 0, brake: +a[1] || 0, steer: Math.max(-1, Math.min(1, +a[2] || 0)), handbrake: !!a[3], fire: !!a[4], reset: !!a[5] });

const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
function slerpInto(out: number[], o: number, a: number[], b: number[], i: number, u: number) {
  let bx = b[i],
    by = b[i + 1],
    bz = b[i + 2],
    bw = b[i + 3];
  const ax = a[i],
    ay = a[i + 1],
    az = a[i + 2],
    aw = a[i + 3];
  if (ax * bx + ay * by + az * bz + aw * bw < 0) {
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  const x = lerp(ax, bx, u),
    y = lerp(ay, by, u),
    z = lerp(az, bz, u),
    w = lerp(aw, bw, u);
  const l = Math.hypot(x, y, z, w) || 1;
  out[o] = x / l;
  out[o + 1] = y / l;
  out[o + 2] = z / l;
  out[o + 3] = w / l;
}

/** A guest's view of the host's game: snapshots in, a blended state out. */
export class Replay {
  private buf: Snap[] = [];
  /** host clock minus local clock, smoothed */
  private offset: number | null = null;
  private played = -1;
  /** how far behind the newest snapshot the picture runs, seconds */
  delay = 0.1;

  push(raw: string) {
    const s = JSON.parse(raw) as Snap;
    const now = performance.now() / 1000;
    const o = s.t - now;
    // follow the host's clock: jump forward at once if a snapshot comes early, drift back slowly if late
    if (this.offset === null || o > this.offset || Math.abs(o - this.offset) > 1) this.offset = o;
    else this.offset += (o - this.offset) * 0.02;
    this.buf.push(s);
    if (this.buf.length > 40) this.buf.shift();
  }

  get ready() {
    return this.buf.length > 0;
  }

  /** The state to draw now: the latest snapshot that is due, any due ones not yet seen (for their events), and the
   * blend between the two snapshots either side of now. */
  frame() {
    const now = performance.now() / 1000 + (this.offset ?? 0) - this.delay;
    const due: Snap[] = [];
    let a = this.buf[0],
      b = this.buf[0];
    for (const s of this.buf) {
      if (s.t <= now) {
        a = s;
        if (s.t > this.played) due.push(s);
      } else {
        b = s;
        break;
      }
      b = s;
    }
    // on the first frame, only the newest: no replaying a backlog of old blasts
    if (this.played < 0 && due.length > 1) due.splice(0, due.length - 1);
    if (due.length) this.played = due[due.length - 1].t;
    const u = b.t > a.t ? Math.max(0, Math.min(1, (now - a.t) / (b.t - a.t))) : 0;
    return { a, b, u, due };
  }

  forget() {
    this.buf.length = 0;
    this.offset = null;
    this.played = -1;
  }
}

/** Blend two snapshots' car rows: position and turn, the rest from the nearer one. */
export function blendCar(a: CarSnap, b: CarSnap, u: number) {
  const out = (u < 0.5 ? a : b).slice();
  for (let k = 0; k < 3; k++) out[C.x + k] = lerp(a[C.x + k], b[C.x + k], u);
  slerpInto(out, C.qx, a, b, C.qx, u);
  out[C.speed] = lerp(a[C.speed], b[C.speed], u);
  out[C.steer] = lerp(a[C.steer], b[C.steer], u);
  return out;
}

export function blendBales(a: number[], b: number[], u: number) {
  const out = a.slice();
  for (let i = 0; i + 6 < a.length && i + 6 < b.length; i += 7) {
    for (let k = 0; k < 3; k++) out[i + k] = lerp(a[i + k], b[i + k], u);
    slerpInto(out, i + 3, a, b, i + 3, u);
  }
  return out;
}

export function blendCam(a: number[], b: number[], u: number) {
  let dy = b[3] - a[3];
  while (dy > Math.PI) dy -= Math.PI * 2;
  while (dy < -Math.PI) dy += Math.PI * 2;
  return [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u), a[3] + dy * u, lerp(a[4], b[4], u)];
}

/** Put the match's numbers (state, clock, scores, who is in) from a snapshot. */
export function applyMatch(match: Match, s: Snap) {
  const [st, t, round, squeeze, humans, rw, mw, dangerId, danger, ...awards] = s.m;
  match.state = STATES[st] ?? 'race';
  match.t = t;
  match.round = round;
  match.squeeze = squeeze;
  match.humans = humans;
  match.roundWinner = rw >= 0 ? match.racers[rw] : null;
  match.matchWinner = mw >= 0 ? match.racers[mw] : null;
  match.dangerId = dangerId ?? -1;
  match.danger = danger ?? 0;
  if (awards.length === 4) match.awards = awards;
  match.racers.forEach((r, i) => {
    const c = s.c[i];
    if (!c) return;
    r.alive = c[C.alive] === 1;
    r.points = c[C.points];
    r.human = c[C.human];
    r.progress = c[C.progress];
  });
}

export { C as CAR_FIELDS };
