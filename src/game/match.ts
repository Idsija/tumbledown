// A match: four cars, one camera that follows whoever is in front, and a simple rule. Fall behind the edge of the
// picture or off the land and you're out; the last car still rolling takes the round; first to five rounds wins.
// The next round starts where the last one ended, all cars side by side behind the winner's spot.

import * as THREE from 'three/webgpu';
import type RAPIER from '@dimforge/rapier3d-compat';
import { Car, DEFAULT_CAR } from '../car/car';
import { CarView, LIVERIES } from '../car/carModel';
import type { Track } from '../track/track';
import type { Terrain } from '../world/terrain';
import { WATER_LEVEL } from '../track/course';
import { autopilot, type DriverStyle } from './autopilot';
import { emptyControls, type Controls } from '../controls';
import { STEP } from '../physics';

export const RULES = {
  /** rounds needed to win the match */
  toWin: 5,
  /** seconds of countdown before a round */
  countdown: 3,
  /** how far past the edge of the picture a car may be before it's out (in screen halves) */
  margin: 0.04,
  /** seconds a car may be off the picture before it's out */
  grace: 0.3,
  /** after this many seconds of a round, the camera starts closing in and pulling ahead, so rounds don't drag */
  squeezeAfter: 18,
  /** how long the squeeze takes to reach full */
  squeezeFor: 20,
  /** and at this many seconds, whoever is in front takes the round */
  timeLimit: 50,
};

export type MatchState = 'attract' | 'countdown' | 'race' | 'roundOver' | 'matchOver';

export interface Racer {
  id: number;
  name: string;
  colour: string;
  car: Car;
  view: CarView;
  /** which human plays it: 0 or 1, or -1 for the computer */
  human: number;
  style: DriverStyle;
  /** a computer driver's top-speed handicap, 0.95..1 */
  pace: number;
  alive: boolean;
  /** seconds spent off the picture, or lost off the land */
  offT: number;
  lostT: number;
  points: number;
  /** distance along the road, counting laps, metres */
  progress: number;
  lastI: number;
  /** last road sample where it was safely on the road */
  safeI: number;
  /** order it went out this round (0 = first out); the winner keeps -1 */
  outOrder: number;
  /** a computer driver's slip: seconds left of running wide or wobbling, and which way */
  mistakeT: number;
  mistakeWide: boolean;
  mistakeSteer: number;
}

const NAMES = ['Red', 'Blue', 'Yellow', 'Green'];
const COLOURS = ['#e9493c', '#3f86f2', '#f4c22c', '#3fbf78'];

export interface MatchEvents {
  knockedOut?: (r: Racer, x: number, y: number, z: number) => void;
  roundWon?: (r: Racer | null) => void;
  matchWon?: (r: Racer) => void;
  go?: () => void;
  /** a new round is lined up (clear the road of anything left from the last one) */
  roundStart?: () => void;
}

export class Match {
  state: MatchState = 'attract';
  /** seconds in the current state */
  t = 0;
  round = 0;
  racers: Racer[] = [];
  roundWinner: Racer | null = null;
  matchWinner: Racer | null = null;
  humans = 0;
  /** online, every player's picture is judged as if it were this wide (width / height), whatever their screen */
  ruleAspect = 0;
  private ruleCam = new THREE.PerspectiveCamera();
  /** how far the camera has closed in, 0..1, when a round drags on */
  squeeze = 0;
  private outCount = 0;
  private v = new THREE.Vector3();

  constructor(
    world: RAPIER.World,
    private track: Track,
    private terrain: Terrain,
    scene: THREE.Scene,
    private events: MatchEvents = {},
  ) {
    const styles: DriverStyle[] = [
      { look: 0.55, nerve: 1.0, line: 0 },
      { look: 0.5, nerve: 1.12, line: 1.2 },
      { look: 0.6, nerve: 0.88, line: -1.2 },
      { look: 0.52, nerve: 0.96, line: 0.6 },
    ];
    for (let i = 0; i < 4; i++) {
      const car = new Car(world, DEFAULT_CAR, 0, 50, i * 10, 0);
      const view = new CarView(DEFAULT_CAR, LIVERIES[i]);
      scene.add(view.root);
      this.racers.push({
        id: i, name: NAMES[i], colour: COLOURS[i], car, view, human: -1, style: styles[i], pace: 1, alive: true,
        offT: 0, lostT: 0, points: 0, progress: 0, lastI: 0, safeI: 0, outOrder: -1, mistakeT: 0, mistakeWide: false, mistakeSteer: 0,
      });
    }
    this.gridAt(2);
  }

  get alive() {
    return this.racers.filter((r) => r.alive);
  }

  /** Start a new match with this many people playing (0 lets the computer drive all four, as a demo). Online,
   * `seats` says which cars people drive (the rest are the computer's). */
  start(humans: number, seats?: number[]) {
    this.humans = seats ? seats.length : humans;
    this.racers.forEach((r, i) => {
      r.human = seats ? (seats.includes(i) ? i : -1) : i < humans ? i : -1;
      r.points = 0;
      r.pace = r.human >= 0 ? 1 : 0.95 + Math.random() * 0.045;
    });
    this.round = 0;
    this.matchWinner = null;
    this.newRound(2);
  }

  /** Line the cars up two by two behind road sample i and count down. */
  private newRound(i: number) {
    this.round++;
    this.roundWinner = null;
    this.outCount = 0;
    this.squeeze = 0;
    // the order on the grid is shuffled each round, so nobody always starts in front
    const order = this.racers.slice().sort(() => Math.random() - 0.5);
    order.forEach((r, k) => this.placeOnGrid(r, i, k));
    this.state = 'countdown';
    this.t = 0;
    this.events.roundStart?.();
  }

  private gridAt(i: number) {
    this.racers.forEach((r, k) => this.placeOnGrid(r, i, k));
  }

  /** tests: line everyone up at sample i and go straight to racing */
  debugGrid(i: number) {
    this.gridAt(i);
    this.state = 'race';
    this.t = 1;
  }

  private placeOnGrid(r: Racer, i: number, slot: number) {
    const row = Math.floor(slot / 2),
      side = slot % 2 === 0 ? -1 : 1;
    const si = i - row * 8;
    const s = this.track.sample(si);
    const lat = side * Math.min(2.1, s.half * 0.42);
    const x = s.x + s.rx * lat,
      z = s.z + s.rz * lat;
    r.car.place(x, this.terrain.heightAt(x, z) + 0.9, z, Math.atan2(s.tx, s.tz));
    r.car.body.setEnabled(true);
    r.view.root.visible = true;
    r.alive = true;
    r.offT = r.lostT = 0;
    r.outOrder = -1;
    const N = this.track.samples.length;
    r.lastI = ((si % N) + N) % N;
    r.safeI = r.lastI;
    // progress only compares cars within a round, so the back row simply starts a little lower
    r.progress = si;
    r.mistakeT = 0;
  }

  /** What each car does this physics step. `human` reads a person's controls. */
  controlsFor(r: Racer, human: (player: number) => Controls): Controls {
    if (!r.alive) return emptyControls();
    // held on the line until the count reaches zero
    if (this.state === 'countdown') return { ...emptyControls(), brake: 1, handbrake: true };
    if (this.state === 'matchOver' && r !== this.matchWinner) return { ...emptyControls(), brake: 0.4 };
    if (r.human >= 0) {
      r.car.pace = 1;
      return human(r.human);
    }
    // now and then a computer driver gets it wrong for a moment: brakes too late and runs wide, or twitches
    if (r.mistakeT > 0) r.mistakeT -= STEP;
    else if (this.state === 'race' && Math.random() < STEP * 0.07) {
      r.mistakeT = 0.5 + Math.random() * 0.8;
      r.mistakeWide = Math.random() < 0.55;
      r.mistakeSteer = (Math.random() < 0.5 ? -1 : 1) * (0.25 + Math.random() * 0.3);
    }
    const slip = r.mistakeT > 0;
    const c = autopilot(r.car, this.track, slip && r.mistakeWide ? { ...r.style, nerve: r.style.nerve * 1.7 } : r.style);
    if (slip && !r.mistakeWide) c.steer = Math.max(-1, Math.min(1, c.steer + r.mistakeSteer));
    // a little rubber band: whoever trails the leader by a lot finds a bit more nerve, the leader eases off a touch
    const lead = this.leader();
    const gap = lead ? lead.progress - r.progress : 0;
    let pace = r.pace;
    if (gap > 14) pace = 1;
    else if (lead === r && this.humans > 0) pace *= 0.96;
    // the handicap lowers the top speed (scaling the throttle alone barely did: the engine still reached it)
    r.car.pace = pace;
    return c;
  }

  leader(): Racer | null {
    let best: Racer | null = null;
    for (const r of this.racers) if (r.alive && (!best || r.progress > best.progress)) best = r;
    return best;
  }

  /** After each physics step: how far along the road each car is, and whether it has gone off the land. */
  afterStep(dt: number) {
    const N = this.track.samples.length;
    for (const r of this.racers) {
      if (!r.alive) continue;
      const t = r.car.body.translation();
      const near = this.track.nearest(t.x, t.z, 40);
      if (near) {
        let d = near.i - r.lastI;
        if (d > N / 2) d -= N;
        if (d < -N / 2) d += N;
        r.progress += d;
        r.lastI = near.i;
        if (Math.abs(near.lat) < this.track.sample(near.i).half + 0.5 && r.car.grounded >= 2) r.safeI = near.i;
      }
      const lost = t.y < WATER_LEVEL - 0.6 || !near || t.y < this.terrain.heightAt(t.x, t.z) - 4;
      r.lostT = lost ? r.lostT + dt : 0;
      // out of the frame during the demo or the countdown: just put it back on the road
      if (r.lostT > 0.5 && (this.state === 'attract' || this.state === 'countdown')) {
        const s = this.track.sample(r.safeI);
        r.car.place(s.x, this.terrain.heightAt(s.x, s.z) + 1, s.z, Math.atan2(s.tx, s.tz));
        r.lostT = 0;
      } else if (r.lostT > 0.6 && this.state === 'race') this.knockOut(r);
    }
  }

  /** Once a frame, after the camera has moved: who has fallen off the picture, and the round's clock. */
  frame(dt: number, camera: THREE.PerspectiveCamera) {
    this.t += dt;
    if (this.state === 'countdown' && this.t >= RULES.countdown) {
      this.state = 'race';
      this.t = 0;
      this.events.go?.();
    }
    if (this.state === 'race') {
      if (this.ruleAspect) {
        this.ruleCam.copy(camera);
        this.ruleCam.aspect = this.ruleAspect;
        this.ruleCam.updateProjectionMatrix();
        camera = this.ruleCam;
      }
      this.squeeze = Math.min(1, Math.max(0, (this.t - RULES.squeezeAfter) / RULES.squeezeFor));
      for (const r of this.racers) {
        if (!r.alive) continue;
        const p = r.view.root.position;
        this.v.set(p.x, p.y + 0.5, p.z).project(camera);
        const m = 1 + RULES.margin;
        const off = this.v.x < -m || this.v.x > m || this.v.y < -m || this.v.y > m + 0.1 || this.v.z > 1;
        r.offT = off ? r.offT + dt : 0;
        if (r.offT > RULES.grace) this.knockOut(r);
      }
      const alive = this.alive;
      const humansLeft = alive.some((r) => r.human >= 0);
      // the round is over when one car is left; or, once every person is out, shortly after (no watching the
      // computer drive on alone)
      if (this.t > RULES.timeLimit) {
        const lead = this.leader();
        for (const r of this.alive) if (r !== lead) this.knockOut(r);
      }
      if (alive.length <= 1 || this.alive.length <= 1 || (this.humans > 0 && !humansLeft && this.t > 0 && this.outCount > 0 && this.humanOutFor(dt) > 1.6)) {
        this.endRound();
      }
    }
    if (this.state === 'roundOver' && this.t > 2.6) {
      if (this.matchWinner) {
        this.state = 'matchOver';
        this.t = 0;
        this.events.matchWon?.(this.matchWinner);
      } else {
        const w = this.roundWinner;
        this.newRound(w ? w.safeI : (this.leader()?.safeI ?? 2));
      }
    }
    // the demo and a finished match roll on by themselves
    if (this.state === 'attract') {
      for (const r of this.racers) r.human = -1;
    }
    if (this.state === 'matchOver' && this.humans === 0 && this.t > 5) this.start(0);
  }

  private humanGoneT = 0;
  private humanOutFor(dt: number) {
    this.humanGoneT += dt;
    return this.humanGoneT;
  }

  private knockOut(r: Racer) {
    if (!r.alive) return;
    r.alive = false;
    r.outOrder = this.outCount++;
    const p = r.view.root.position;
    this.events.knockedOut?.(r, p.x, p.y, p.z);
    r.view.root.visible = false;
    r.car.body.setEnabled(false);
    r.car.body.setTranslation({ x: 0, y: -50 - r.id * 5, z: 0 }, false);
  }

  private endRound() {
    this.humanGoneT = 0;
    // the winner is the last car still in, or if the people are all out, whoever of the rest is in front
    const w = this.leader();
    this.roundWinner = w;
    if (w) {
      w.points++;
      if (w.points >= RULES.toWin) this.matchWinner = w;
    }
    this.state = 'roundOver';
    this.t = 0;
    this.events.roundWon?.(w);
  }

  /** Where the shared camera should look: mostly at the leader, pulled a little back toward the pack. */
  focus() {
    const lead = this.leader();
    const alive = this.alive;
    if (!lead) return null;
    const lp = lead.view.root.position;
    let cx = 0,
      cz = 0,
      cy = 0;
    for (const r of alive) {
      const p = r.view.root.position;
      cx += p.x;
      cy += p.y;
      cz += p.z;
    }
    cx /= alive.length;
    cy /= alive.length;
    cz /= alive.length;
    // never further back from the leader than this, so the leader stays well inside the frame
    const k = 0.2;
    let fx = lp.x + (cx - lp.x) * k,
      fz = lp.z + (cz - lp.z) * k;
    const d = Math.hypot(fx - lp.x, fz - lp.z);
    if (d > 6) {
      fx = lp.x + ((fx - lp.x) / d) * 6;
      fz = lp.z + ((fz - lp.z) / d) * 6;
    }
    const v = lead.car.body.linvel();
    // when a round drags on the frame pulls ahead of the leader, and whoever can't keep up drops out of it
    const sp = Math.hypot(v.x, v.z) || 1;
    const push = this.squeeze * 7;
    fx += (v.x / sp) * push * Math.min(1, sp / 8);
    fz += (v.z / sp) * push * Math.min(1, sp / 8);
    return { x: fx, y: lp.y + (cy - lp.y) * k, z: fz, vx: v.x, vz: v.z, speed: lead.car.speed };
  }
}
