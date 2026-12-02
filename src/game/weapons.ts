// Weapons. Crates along the road hand out one of six things that are funny to be hit by: a rocket that runs along
// the ground, a mortar lobbed onto whoever is in front, mines and oil dropped behind, a ram charge, and a magnet that
// drags the car ahead back to you. Cars that are out drop bombs from the sky on the ones still in.
//
// All of it lives in `state` as plain numbers, so a game online can send it as it is; the drawing is in weaponArt.

import type RAPIER from '@dimforge/rapier3d-compat';
import type { Match, Racer } from './match';
import type { Track } from '../track/track';
import type { Terrain } from '../world/terrain';
import type { Breakables } from '../world/breakables';
import type { Controls } from '../controls';

export type WeaponKind = 'rocket' | 'mortar' | 'mine' | 'oil' | 'ram' | 'magnet';
export const KINDS: WeaponKind[] = ['rocket', 'mortar', 'mine', 'oil', 'ram', 'magnet'];

export const WEAPONS: Record<WeaponKind, { name: string; uses: number; colour: string }> = {
  rocket: { name: 'Rocket', uses: 1, colour: '#ff7a3d' },
  mortar: { name: 'Mortar', uses: 1, colour: '#8d6bf0' },
  mine: { name: 'Mines', uses: 2, colour: '#e9493c' },
  oil: { name: 'Oil', uses: 2, colour: '#3a3350' },
  ram: { name: 'Ram', uses: 1, colour: '#f4c22c' },
  magnet: { name: 'Magnet', uses: 1, colour: '#3f86f2' },
};

export const TUNE = {
  crateEvery: 125,
  crateBack: 7,
  rocketSpeed: 64,
  rocketLife: 2.4,
  // blast radii: about one and a half car lengths, so a near miss on a wide road is a miss
  rocketBlast: 4.8,
  mortarBlast: 5.5,
  mortarFlight: 1.6,
  mineBlast: 4.5,
  mineArm: 0.8,
  strikeBlast: 5,
  strikeFall: 1.1,
  strikeCool: 3.2,
  aimSpeed: 20,
  aimReach: 26,
  slickR: 3.4,
  slickLife: 16,
  oilGrip: 0.42,
  ramTime: 2.2,
  magnetTime: 2.8,
  /** how hard a magnet drags the car it holds, m/s per second */
  magnetPull: 11,
};

export interface Rocket {
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  owner: number;
  age: number;
}
/** a mortar shell or a bomb from the sky, flying from 0 to 1 over T seconds */
export interface Shell {
  x0: number;
  y0: number;
  z0: number;
  x1: number;
  y1: number;
  z1: number;
  /** height of the arc above the straight line */
  h: number;
  T: number;
  age: number;
  owner: number;
  r: number;
  kind: 'mortar' | 'strike';
}
export interface Mine {
  x: number;
  y: number;
  z: number;
  age: number;
  owner: number;
}
export interface Slick {
  x: number;
  y: number;
  z: number;
  age: number;
}
export interface Beam {
  from: number;
  to: number;
  t: number;
}
export interface Arms {
  kind: WeaponKind | null;
  uses: number;
  /** seconds left of a ram charge, and of slipping on oil */
  ramT: number;
  oilT: number;
  /** a knocked-out player's bomb sight: offset from the middle of the picture, and seconds until the next bomb */
  aimX: number;
  aimZ: number;
  aimOn: boolean;
  cool: number;
}

export interface WeaponState {
  arms: Arms[];
  rockets: Rocket[];
  shells: Shell[];
  mines: Mine[];
  slicks: Slick[];
  beams: Beam[];
  /** per crate: seconds until it is back (0: there) */
  gone: number[];
}

export type BoomKind = 'rocket' | 'mortar' | 'mine' | 'strike' | 'fizzle';

export interface WeaponEvents {
  boom?: (x: number, y: number, z: number, r: number, kind: BoomKind) => void;
  fired?: (r: Racer, kind: WeaponKind, x: number, y: number, z: number) => void;
  got?: (r: Racer, kind: WeaponKind) => void;
  hit?: (victim: Racer, by: Racer | null, how: 'blast' | 'ram' | 'magnet' | 'oil') => void;
}

const MAX = { rockets: 12, shells: 16, mines: 12, slicks: 8 };

/** a body's nose direction, flattened to the ground */
function nose(body: RAPIER.RigidBody) {
  const q = body.rotation();
  const fx = 2 * (q.x * q.z + q.w * q.y),
    fz = 1 - 2 * (q.x * q.x + q.y * q.y);
  const l = Math.hypot(fx, fz) || 1;
  return { x: fx / l, z: fz / l };
}

export class Weapons {
  readonly state: WeaponState;
  readonly crates: { x: number; y: number; z: number }[] = [];
  /** which way the camera looks (the bomb sight moves across the picture) */
  camYaw = 0;
  events: WeaponEvents = {};
  /** per racer: was fire held last step, seconds a computer has held its weapon, when it next thinks */
  private pressed = [false, false, false, false];
  private heldT = [0, 0, 0, 0];
  private think = [0, 0, 0, 0];
  private rammed = [0, 0, 0, 0].map(() => [0, 0, 0, 0]);
  private strikeT = [0, 0, 0, 0];

  constructor(
    private match: Match,
    track: Track,
    private terrain: Terrain,
    private breakables: Breakables,
    private bales: RAPIER.RigidBody[],
  ) {
    // a row of three crates across the road every so often
    const N = track.samples.length;
    for (let s = 70; s < track.length - 40; s += TUNE.crateEvery) {
      const p = track.sample(Math.round((s / track.length) * N));
      for (const lat of [-0.55, 0, 0.55]) {
        const x = p.x + p.rx * lat * p.half,
          z = p.z + p.rz * lat * p.half;
        this.crates.push({ x, y: terrain.heightAt(x, z) + 0.95, z });
      }
    }
    this.state = { arms: [], rockets: [], shells: [], mines: [], slicks: [], beams: [], gone: this.crates.map(() => 0) };
    for (let i = 0; i < 4; i++) this.state.arms.push({ kind: null, uses: 0, ramT: 0, oilT: 0, aimX: 0, aimZ: 0, aimOn: false, cool: 0 });
  }

  /** a new round: nobody carries anything, nothing is left lying about */
  reset() {
    const s = this.state;
    s.rockets.length = s.shells.length = s.mines.length = s.slicks.length = s.beams.length = 0;
    s.gone.fill(0);
    for (const a of s.arms) Object.assign(a, { kind: null, uses: 0, ramT: 0, oilT: 0, aimX: 0, aimZ: 0, aimOn: false, cool: 0 });
    this.heldT.fill(0);
    this.strikeT = [0, 0, 0, 0].map(() => 4 + Math.random() * 4);
    for (const r of this.match.racers) {
      r.car.boost = 0;
      r.car.gripScale = 1;
    }
  }

  /** One physics step. `ctl` is what each racer's driver asks for (a knocked-out person's too). */
  step(dt: number, ctl: Controls[]) {
    const m = this.match,
      s = this.state;
    const racing = m.state === 'race';
    for (let k = 0; k < s.gone.length; k++) if (s.gone[k] > 0) s.gone[k] = Math.max(0, s.gone[k] - dt);
    const focus = racing ? m.focus() : null;

    for (const r of m.racers) {
      const a = s.arms[r.id];
      const c = ctl[r.id];
      const press = r.human >= 0 && c.fire && !this.pressed[r.id];
      if (r.human >= 0) this.pressed[r.id] = c.fire;
      a.ramT = Math.max(0, a.ramT - dt);
      a.oilT = Math.max(0, a.oilT - dt);
      r.car.boost = a.ramT > 0 ? 1 : 0;
      r.car.gripScale = a.oilT > 0 ? TUNE.oilGrip : 1;
      for (let k = 0; k < 4; k++) this.rammed[r.id][k] = Math.max(0, this.rammed[r.id][k] - dt);
      a.aimOn = false;
      if (r.alive) {
        if (!racing) continue;
        const t = r.car.body.translation();
        // drive through a crate to pick up a weapon (only with empty hands, so it's left for the others)
        if (!a.kind)
          for (let k = 0; k < this.crates.length; k++) {
            const cr = this.crates[k];
            if (s.gone[k] > 0 || (cr.x - t.x) ** 2 + (cr.z - t.z) ** 2 > 2.6 * 2.6 || Math.abs(cr.y - t.y) > 3) continue;
            s.gone[k] = TUNE.crateBack;
            a.kind = this.draw(r);
            a.uses = WEAPONS[a.kind].uses;
            this.heldT[r.id] = 0;
            this.events.got?.(r, a.kind);
            break;
          }
        if (a.kind) {
          this.heldT[r.id] += dt;
          if (r.human >= 0 ? press : this.cpuWants(r, dt)) this.use(r);
        }
        if (a.ramT > 0) this.ramHits(r);
      } else if (racing && focus && m.alive.length >= 2) {
        // out of the round: drop bombs on the ones still in
        a.cool = Math.max(0, a.cool - dt);
        if (r.human >= 0) {
          a.aimOn = true;
          const fx = Math.sin(this.camYaw),
            fz = Math.cos(this.camYaw);
          // right across the picture, and up the picture (away from the camera)
          const sx = -fz,
            sz = fx;
          const mx = c.steer,
            my = c.throttle - c.brake;
          a.aimX += (sx * mx + fx * my) * TUNE.aimSpeed * dt;
          a.aimZ += (sz * mx + fz * my) * TUNE.aimSpeed * dt;
          const l = Math.hypot(a.aimX, a.aimZ);
          if (l > TUNE.aimReach) {
            a.aimX *= TUNE.aimReach / l;
            a.aimZ *= TUNE.aimReach / l;
          }
          if (press && a.cool <= 0) {
            this.strike(r, focus.x + a.aimX, focus.z + a.aimZ);
            a.cool = TUNE.strikeCool;
          }
        } else {
          // a computer that's out aims at someone, roughly
          this.strikeT[r.id] -= dt;
          if (this.strikeT[r.id] <= 0) {
            this.strikeT[r.id] = 5.5 + Math.random() * 4;
            const live = m.alive;
            const v = live[Math.floor(Math.random() * live.length)];
            const p = v.car.body.translation(),
              vel = v.car.body.linvel();
            const ang = Math.random() * Math.PI * 2,
              miss = 1.5 + Math.random() * 4;
            this.strike(r, p.x + vel.x * 1.1 + Math.cos(ang) * miss, p.z + vel.z * 1.1 + Math.sin(ang) * miss);
          }
        }
      }
    }

    this.stepRockets(dt);
    this.stepShells(dt);
    this.stepMines(dt);
    this.stepSlicks(dt);
    this.stepBeams(dt);
  }

  /** which weapon a crate gives: those in front get things to drop behind, those at the back things to throw forward */
  private draw(r: Racer): WeaponKind {
    const live = this.match.alive.slice().sort((a, b) => b.progress - a.progress);
    const rank = live.length > 1 ? live.indexOf(r) / (live.length - 1) : 0.5;
    const front: Record<WeaponKind, number> = { rocket: 1.2, mortar: 0.4, mine: 3, oil: 3, ram: 1, magnet: 0.3 };
    const back: Record<WeaponKind, number> = { rocket: 2.4, mortar: 3, mine: 0.6, oil: 0.6, ram: 1.8, magnet: 1.2 };
    // only one lot of oil about at a time: none while a slick is down or someone carries oil
    const oilAbout = this.state.slicks.length > 0 || this.state.arms.some((a) => a.kind === 'oil');
    const w = KINDS.map((k) => (k === 'oil' && oilAbout ? 0 : front[k] + (back[k] - front[k]) * rank));
    let pick = Math.random() * w.reduce((x, y) => x + y, 0);
    for (let i = 0; i < KINDS.length; i++) if ((pick -= w[i]) <= 0) return KINDS[i];
    return 'rocket';
  }

  /** A computer driver decides whether now is a good moment. */
  private cpuWants(r: Racer, dt: number) {
    this.think[r.id] -= dt;
    if (this.think[r.id] > 0) return false;
    this.think[r.id] = 0.2 + Math.random() * 0.15;
    const kind = this.state.arms[r.id].kind!;
    const held = this.heldT[r.id];
    if (held < 0.6) return false;
    if (held > 11) return true;
    const t = r.car.body.translation(),
      f = nose(r.car.body);
    for (const o of this.match.alive) {
      if (o === r) continue;
      const p = o.car.body.translation();
      const dx = p.x - t.x,
        dz = p.z - t.z;
        const d = Math.hypot(dx, dz) || 1;
      const ahead = (dx * f.x + dz * f.z) / d;
      if (kind === 'rocket' && d < 45 && ahead > 0.95) return true;
      if (kind === 'mortar' && held > 1.2 && o.progress > r.progress) return true;
      if ((kind === 'mine' || kind === 'oil') && d < 22 && ahead < -0.6) return true;
      if (kind === 'ram' && d < 14 && ahead > 0.8) return true;
      if (kind === 'magnet' && d > 9 && d < 40 && ahead > 0.6) return true;
    }
    // a mortar with nobody ahead: lob it back at whoever is close behind
    if (kind === 'mortar' && held > 4) return true;
    return false;
  }

  /** Use one of whatever r carries. */
  use(r: Racer) {
    const s = this.state,
      a = s.arms[r.id];
    const kind = a.kind;
    if (!kind) return;
    a.uses--;
    if (a.uses <= 0) a.kind = null;
    this.heldT[r.id] = 0;
    const body = r.car.body;
    const t = body.translation(),
      v = body.linvel(),
      f = nose(body);
    if (kind === 'rocket') {
      const sp = TUNE.rocketSpeed + Math.max(0, v.x * f.x + v.z * f.z);
      s.rockets.push({ x: t.x + f.x * 2.6, y: t.y + 0.5, z: t.z + f.z * 2.6, vx: f.x * sp, vz: f.z * sp, owner: r.id, age: 0 });
      if (s.rockets.length > MAX.rockets) s.rockets.shift();
    } else if (kind === 'mortar') {
      const target = this.mortarTarget(r);
      let x1: number, z1: number;
      if (target) {
        const p = target.car.body.translation(),
          tv = target.car.body.linvel();
        x1 = p.x + tv.x * TUNE.mortarFlight * 0.9;
        z1 = p.z + tv.z * TUNE.mortarFlight * 0.9;
      } else {
        x1 = t.x + f.x * 40;
        z1 = t.z + f.z * 40;
      }
      const d = Math.hypot(x1 - t.x, z1 - t.z);
      s.shells.push({ x0: t.x, y0: t.y + 1.4, z0: t.z, x1, y1: this.terrain.heightAt(x1, z1), z1, h: 10 + d * 0.25, T: TUNE.mortarFlight, age: 0, owner: r.id, r: TUNE.mortarBlast, kind: 'mortar' });
      if (s.shells.length > MAX.shells) s.shells.shift();
    } else if (kind === 'mine') {
      const x = t.x - f.x * 2.8,
        z = t.z - f.z * 2.8;
      s.mines.push({ x, y: this.terrain.heightAt(x, z), z, age: 0, owner: r.id });
      if (s.mines.length > MAX.mines) s.mines.shift();
    } else if (kind === 'oil') {
      const x = t.x - f.x * 3.6,
        z = t.z - f.z * 3.6;
      s.slicks.push({ x, y: this.terrain.heightAt(x, z), z, age: 0 });
      if (s.slicks.length > MAX.slicks) s.slicks.shift();
    } else if (kind === 'ram') {
      a.ramT = TUNE.ramTime;
    } else if (kind === 'magnet') {
      const target = this.magnetTarget(r);
      if (target) s.beams.push({ from: r.id, to: target.id, t: TUNE.magnetTime });
    }
    this.events.fired?.(r, kind, t.x, t.y, t.z);
  }

  /** the car to lob a mortar at: the nearest one ahead on the road, else the nearest behind */
  private mortarTarget(r: Racer) {
    let best: Racer | null = null,
      bestGap = Infinity;
    for (const o of this.match.alive) {
      if (o === r) continue;
      const gap = o.progress - r.progress;
      const score = gap > 0 ? gap : 1000 - gap;
      if (score < bestGap) {
        bestGap = score;
        best = o;
      }
    }
    return best;
  }

  /** the car a magnet grabs: the nearest one in front within reach (never one behind) */
  private magnetTarget(r: Racer) {
    const t = r.car.body.translation(),
      f = nose(r.car.body);
    let best: Racer | null = null,
      bestD = Infinity;
    for (const o of this.match.alive) {
      if (o === r) continue;
      const p = o.car.body.translation();
      const dx = p.x - t.x,
        dz = p.z - t.z;
      const d = Math.hypot(dx, dz);
      const ahead = (dx * f.x + dz * f.z) / (d || 1);
      if (d < 55 && ahead > 0.3 && o.progress > r.progress && d < bestD) {
        bestD = d;
        best = o;
      }
    }
    return best;
  }

  /** A bomb from the sky, falling on (x, z). */
  private strike(r: Racer, x: number, z: number) {
    const y = this.terrain.heightAt(x, z);
    const s = this.state;
    s.shells.push({ x0: x + (Math.random() - 0.5) * 6, y0: y + 70, z0: z + (Math.random() - 0.5) * 6, x1: x, y1: y, z1: z, h: 0, T: TUNE.strikeFall, age: 0, owner: r.id, r: TUNE.strikeBlast, kind: 'strike' });
    if (s.shells.length > MAX.shells) s.shells.shift();
    this.events.fired?.(r, 'mortar', x, y + 70, z);
  }

  private ramHits(r: Racer) {
    const body = r.car.body;
    const t = body.translation(),
      f = nose(body);
    for (const o of this.match.alive) {
      if (o === r || this.rammed[r.id][o.id] > 0) continue;
      const p = o.car.body.translation();
      const dx = p.x - t.x,
        dz = p.z - t.z;
      const d = Math.hypot(dx, dz);
      if (d > 3.8 || Math.abs(p.y - t.y) > 2.5 || (dx * f.x + dz * f.z) / (d || 1) < 0.3) continue;
      this.rammed[r.id][o.id] = 0.7;
      // thrown along and sideways, up and spinning
      let ux = dx / (d || 1) + f.x * 0.7,
        uz = dz / (d || 1) + f.z * 0.7;
      const l = Math.hypot(ux, uz) || 1;
      ux /= l;
      uz /= l;
      const m = o.car.body.mass();
      o.car.body.applyImpulse({ x: ux * 15 * m, y: 7.5 * m, z: uz * 15 * m }, true);
      o.car.body.applyTorqueImpulse({ x: (Math.random() - 0.5) * 3500, y: (Math.random() - 0.5) * 5000, z: (Math.random() - 0.5) * 3500 }, true);
      this.events.hit?.(o, r, 'ram');
    }
  }

  private stepRockets(dt: number) {
    const s = this.state;
    for (let i = s.rockets.length - 1; i >= 0; i--) {
      const k = s.rockets[i];
      k.age += dt;
      // turn a little toward a car in front of it
      const sp = Math.hypot(k.vx, k.vz) || 1;
      const dx = k.vx / sp,
        dz = k.vz / sp;
      let best: Racer | null = null,
        bestD = 42;
      for (const o of this.match.alive) {
        if (o.id === k.owner && k.age < 1) continue;
        const p = o.car.body.translation();
        const ox = p.x - k.x,
          oz = p.z - k.z;
        const d = Math.hypot(ox, oz);
        if (d < bestD && (ox * dx + oz * dz) / (d || 1) > 0.82) {
          bestD = d;
          best = o;
        }
      }
      if (best) {
        const p = best.car.body.translation();
        const want = Math.atan2(p.x - k.x, p.z - k.z),
          now = Math.atan2(dx, dz);
        let turn = want - now;
        while (turn > Math.PI) turn -= Math.PI * 2;
        while (turn < -Math.PI) turn += Math.PI * 2;
        const a = now + Math.max(-1.8 * dt, Math.min(1.8 * dt, turn));
        k.vx = Math.sin(a) * sp;
        k.vz = Math.cos(a) * sp;
      }
      // move in small steps, so it can't skip through a car
      let hit = false;
      const sub = 3;
      for (let j = 0; j < sub && !hit; j++) {
        k.x += (k.vx * dt) / sub;
        k.z += (k.vz * dt) / sub;
        const g = this.terrain.heightAt(k.x, k.z);
        // it skims the ground a metre up, over hills and down dips
        k.y += (g + 1.0 - k.y) * 0.22;
        if (k.y < g + 0.25) hit = true;
        for (const o of this.match.alive) {
          if (o.id === k.owner && k.age < 0.5) continue;
          const p = o.car.body.translation();
          if ((p.x - k.x) ** 2 + (p.z - k.z) ** 2 < 2.1 * 2.1 && Math.abs(p.y - k.y) < 2) hit = true;
        }
        for (const b of this.bales) {
          const p = b.translation();
          if ((p.x - k.x) ** 2 + (p.z - k.z) ** 2 < 1.7 * 1.7 && Math.abs(p.y - k.y) < 2) hit = true;
        }
        for (const p of this.breakables.near(k.x, k.z, 3)) {
          if (p.broken) continue;
          const d = this.breakables.distance(p, k.x, k.z);
          if ((p.kind === 'tree' || p.kind === 'rock') && d < 1.2) hit = true;
          else if (d < 0.9) this.breakables.breakPiece(p, { vx: k.vx * 0.25, vy: 6, vz: k.vz * 0.25, ax: 0, ay: 0, az: 0 });
        }
      }
      if (hit || k.age > TUNE.rocketLife) {
        s.rockets.splice(i, 1);
        this.blast(k.x, k.y, k.z, hit ? TUNE.rocketBlast : TUNE.rocketBlast * 0.6, hit ? 1 : 0.5, hit ? 'rocket' : 'fizzle', k.owner);
      }
    }
  }

  private stepShells(dt: number) {
    const s = this.state;
    for (let i = s.shells.length - 1; i >= 0; i--) {
      const sh = s.shells[i];
      sh.age += dt;
      if (sh.age >= sh.T) {
        s.shells.splice(i, 1);
        this.blast(sh.x1, sh.y1 + 0.3, sh.z1, sh.r, sh.kind === 'mortar' ? 1.15 : 1, sh.kind, sh.owner);
      }
    }
  }

  private stepMines(dt: number) {
    const s = this.state;
    for (let i = s.mines.length - 1; i >= 0; i--) {
      const mn = s.mines[i];
      mn.age += dt;
      if (mn.age < TUNE.mineArm) continue;
      let go = mn.age > 45;
      for (const o of this.match.alive) {
        const p = o.car.body.translation();
        if ((p.x - mn.x) ** 2 + (p.z - mn.z) ** 2 < 2.4 * 2.4 && Math.abs(p.y - mn.y) < 2.5) go = true;
      }
      if (go) {
        s.mines.splice(i, 1);
        this.blast(mn.x, mn.y + 0.3, mn.z, TUNE.mineBlast, 1, 'mine', mn.owner);
      }
    }
  }

  private stepSlicks(dt: number) {
    const s = this.state;
    for (let i = s.slicks.length - 1; i >= 0; i--) {
      const sl = s.slicks[i];
      sl.age += dt;
      if (sl.age > TUNE.slickLife) {
        s.slicks.splice(i, 1);
        continue;
      }
      const R = TUNE.slickR * Math.min(1, (TUNE.slickLife - sl.age) / 2) * Math.min(1, 0.4 + sl.age * 3);
      for (const o of this.match.alive) {
        const p = o.car.body.translation();
        if ((p.x - sl.x) ** 2 + (p.z - sl.z) ** 2 > R * R || Math.abs(p.y - sl.y) > 2 || o.car.grounded === 0) continue;
        const a = s.arms[o.id];
        if (a.oilT <= 0 && o.car.speed > 6) {
          // first touch of oil: a twitch one way or the other
          const dir = Math.random() < 0.5 ? -1 : 1;
          o.car.body.applyTorqueImpulse({ x: 0, y: dir * (1800 + Math.random() * 1600), z: 0 }, true);
          this.events.hit?.(o, null, 'oil');
        }
        a.oilT = 0.9;
      }
    }
  }

  private stepBeams(dt: number) {
    const s = this.state,
      racers = this.match.racers;
    for (let i = s.beams.length - 1; i >= 0; i--) {
      const b = s.beams[i];
      b.t -= dt;
      const from = racers[b.from],
        to = racers[b.to];
      if (b.t <= 0 || !from.alive || !to.alive) {
        s.beams.splice(i, 1);
        continue;
      }
      const p = from.car.body.translation(),
        q = to.car.body.translation();
      const dx = p.x - q.x,
        dz = p.z - q.z;
      const d = Math.hypot(dx, dz) || 1;
      if (d < 4.2) {
        // clonk: they meet
        s.beams.splice(i, 1);
        this.events.hit?.(to, from, 'magnet');
        continue;
      }
      const ux = dx / d,
        uz = dz / d;
      const mt = to.car.body.mass(),
        mf = from.car.body.mass();
      // the one grabbed is dragged back hard; the one holding the magnet is pulled forward a little
      to.car.body.applyImpulse({ x: ux * TUNE.magnetPull * mt * dt, y: 1.5 * mt * dt, z: uz * TUNE.magnetPull * mt * dt }, true);
      from.car.body.applyImpulse({ x: -ux * 7 * mf * dt, y: 0, z: -uz * 7 * mf * dt }, true);
    }
  }

  /** A blast at (x, y, z): cars, bales and loose bits inside radius r are thrown outward, harder nearer the middle. */
  blast(x: number, y: number, z: number, r: number, power: number, kind: BoomKind, owner = -1) {
    const by = owner >= 0 ? this.match.racers[owner] : null;
    for (const o of this.match.alive) {
      const p = o.car.body.translation();
      let dx = p.x - x,
        dz = p.z - z;
      // a blast reaches as far sideways at any height within reach: a cylinder, not a ball
      const d = Math.hypot(dx, dz);
      if (d > r || Math.abs(p.y - y) > 3) continue;
      const f = Math.pow(1 - d / r, 0.6) * power * (0.8 + Math.random() * 0.4);
      const l = Math.hypot(dx, dz);
      if (l < 0.3) {
        const a = Math.random() * Math.PI * 2;
        dx = Math.cos(a);
        dz = Math.sin(a);
      } else {
        dx /= l;
        dz /= l;
      }
      const m = o.car.body.mass();
      // mostly up: a blast throws a car into the air more than along the road, and only as hard as it was hit
      o.car.body.applyImpulse({ x: dx * f * 10 * m, y: f * 12.5 * m, z: dz * f * 10 * m }, true);
      o.car.body.applyTorqueImpulse({ x: (Math.random() - 0.5) * f * 4200, y: (Math.random() - 0.5) * f * 3000, z: (Math.random() - 0.5) * f * 4200 }, true);
      this.events.hit?.(o, by, 'blast');
    }
    const push = (b: RAPIER.RigidBody, k: number) => {
      const p = b.translation();
      const dx = p.x - x,
        dz = p.z - z;
      const d = Math.hypot(dx, dz, (p.y - y) * 0.7);
      if (d > r) return;
      const f = (1 - d / r) * power * k;
      const l = Math.hypot(dx, dz) || 1;
      const m = b.mass();
      b.applyImpulse({ x: (dx / l) * f * 12 * m, y: (f * 9 + 2) * m, z: (dz / l) * f * 12 * m }, true);
      b.applyTorqueImpulse({ x: (Math.random() - 0.5) * f * m * 2, y: (Math.random() - 0.5) * f * m * 2, z: (Math.random() - 0.5) * f * m * 2 }, true);
    };
    for (const b of this.bales) push(b, 1);
    for (const p of this.breakables.near(x, z, r + 2)) if (p.broken && p.body.isDynamic()) push(p.body, 0.8);
    this.breakables.explode(x, y, z, r, power * 14);
    // other mines nearby go up too, a moment later
    for (const mn of this.state.mines) if ((mn.x - x) ** 2 + (mn.z - z) ** 2 < r * r * 0.6) mn.age = Math.max(mn.age, 44.9);
    this.events.boom?.(x, y, z, r, kind);
  }
}
