// A match: four cars and one camera that keeps the car in front and the car at the back both in the picture,
// pulling back as they spread out. It can only pull back so far: when the gap between the two cars farthest apart
// reaches that limit, the one of them that is behind on the road is out. Falling off the land is out too. The last
// car still rolling takes the round. Points go both ways (a tug of war): everyone starts on 6, the winner of a
// round gets 2 and the runner-up 1, the first car out loses 2 and the second 1; first to 12 wins the match.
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
  /** 'tug': points both ways, start on `tugStart`, first to `toWin`. 'rounds': one point a round, first to `toWin`. */
  scoring: 'tug' as 'tug' | 'rounds',
  /** points (or rounds) needed to win the match */
  toWin: 12,
  /** everyone's points at the start of a tug-of-war match */
  tugStart: 6,
  /** per round, by the order the cars went out: first out, second out, runner-up, winner */
  tugAwards: [-2, -1, 1, 2],
  /** after this many seconds of a match, nobody loses points any more, so it always comes to an end */
  tugSoftLimit: 360,
  /** seconds of countdown before a round */
  countdown: 3,
  /** metres between the two cars farthest apart at which the one behind is out (about ten car lengths) */
  knockGap: 40,
  /** what the limit closes in to when a round drags on */
  knockGapMin: 24,
  /** the car at the back is warned from this share of the limit */
  warnAt: 0.75,
  /** after this many seconds of a round, the limit starts closing in, so rounds don't drag */
  squeezeAfter: 25,
  /** how long the squeeze takes to reach full */
  squeezeFor: 20,
  /** and at this many seconds (a safety net, rarely reached), whoever is in front takes the round */
  timeLimit: 90,
};
if (RULES.scoring === 'rounds') RULES.toWin = 5;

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
  /** seconds lost off the land */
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
  /** how far the knockout limit has closed in, 0..1, when a round drags on */
  squeeze = 0;
  /** the two cars farthest apart and the gap between them, metres; `back` is the one of them behind on the road */
  gap = 0;
  back: Racer | null = null;
  /** the car in danger of going out (-1: none) and how close it is, 0..1 */
  dangerId = -1;
  danger = 0;
  /** each car's points change in the last round */
  awards = [0, 0, 0, 0];
  /** seconds since the match started */
  matchT = 0;
  private outCount = 0;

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
        lostT: 0, points: 0, progress: 0, lastI: 0, safeI: 0, outOrder: -1, mistakeT: 0, mistakeWide: false, mistakeSteer: 0,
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
      r.points = RULES.scoring === 'tug' ? RULES.tugStart : 0;
      r.pace = r.human >= 0 ? 1 : 0.95 + Math.random() * 0.045;
    });
    this.round = 0;
    this.matchT = 0;
    this.awards = [0, 0, 0, 0];
    this.matchWinner = null;
    this.newRound(2);
  }

  /** Line the cars up two by two behind road sample i and count down. */
  private newRound(i: number) {
    this.round++;
    this.roundWinner = null;
    this.outCount = 0;
    this.squeeze = 0;
    this.gap = 0;
    this.back = null;
    this.dangerId = -1;
    this.danger = 0;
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
    r.lostT = 0;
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

  /** The two cars farthest apart (cars already falling don't count), the gap between them, and which is behind. */
  private measure() {
    let live = this.racers.filter((r) => r.alive && r.lostT === 0);
    if (live.length < 2) live = this.alive;
    let a: Racer | null = null,
      b: Racer | null = null,
      best = -1;
    for (let i = 0; i < live.length; i++)
      for (let j = i + 1; j < live.length; j++) {
        const p = live[i].car.body.translation(),
          q = live[j].car.body.translation();
        const d = Math.hypot(p.x - q.x, p.z - q.z);
        if (d > best) {
          best = d;
          a = live[i];
          b = live[j];
        }
      }
    this.gap = Math.max(0, best);
    this.back = a && b ? (a.progress < b.progress ? a : b) : null;
    return { a, b };
  }

  /** the gap at which the car at the back is out, now */
  get limit() {
    return RULES.knockGap + (RULES.knockGapMin - RULES.knockGap) * this.squeeze;
  }

  /** Once a frame: who has dropped too far behind, and the round's clock. */
  frame(dt: number) {
    this.t += dt;
    if (this.state !== 'attract') this.matchT += dt;
    if (this.state === 'countdown' && this.t >= RULES.countdown) {
      this.state = 'race';
      this.t = 0;
      this.events.go?.();
    }
    if (this.state === 'race') {
      this.squeeze = Math.min(1, Math.max(0, (this.t - RULES.squeezeAfter) / RULES.squeezeFor));
      // the gap rule: the camera can only pull back so far, and the car left at the back is out
      this.measure();
      const lim = this.limit;
      if (this.back && this.alive.length >= 2 && this.gap >= lim) {
        this.knockOut(this.back);
        this.measure();
      }
      const share = this.alive.length >= 2 ? this.gap / lim : 0;
      this.danger = Math.max(0, Math.min(1, (share - RULES.warnAt) / (1 - RULES.warnAt)));
      this.dangerId = this.danger > 0 && this.back ? this.back.id : -1;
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
    this.dangerId = -1;
    this.danger = 0;
    // the winner is the last car still in, or if the people are all out, whoever of the rest is in front
    const w = this.leader();
    this.roundWinner = w;
    this.awards = [0, 0, 0, 0];
    if (RULES.scoring === 'rounds') {
      if (w) {
        w.points++;
        this.awards[w.id] = 1;
      }
    } else {
      // the order they finished in: out first to last, then any still in (computer cars when the people are all
      // out) from furthest behind, the winner last
      const out = this.racers.filter((r) => !r.alive).sort((a, b) => a.outOrder - b.outOrder);
      const still = this.racers.filter((r) => r.alive && r !== w).sort((a, b) => a.progress - b.progress);
      const order = [...out, ...still];
      if (w) order.push(w);
      const table = RULES.tugAwards;
      order.forEach((r, k) => {
        // the awards line up from the end: the winner gets the last, the runner-up the one before, and so on
        let a = table[table.length - order.length + k] ?? 0;
        // you can't win the match by coming second
        if (r !== w && a > 0 && r.points + a >= RULES.toWin) a = 0;
        // late in a long match nobody loses points, so it always comes to an end
        if (a < 0 && this.matchT > RULES.tugSoftLimit) a = 0;
        a = Math.max(-r.points, a);
        r.points += a;
        this.awards[r.id] = a;
      });
    }
    if (w && w.points >= RULES.toWin) this.matchWinner = w;
    this.state = 'roundOver';
    this.t = 0;
    this.events.roundWon?.(w);
  }

  /** Where the shared camera should look: halfway between the two cars farthest apart, and how far apart they are
   * (the camera pulls back to keep both in the picture). */
  focus() {
    const lead = this.leader();
    if (!lead) return null;
    const { a, b } = this.measure();
    const v = lead.car.body.linvel();
    if (!a || !b) {
      const p = lead.view.root.position;
      return { x: p.x, y: p.y, z: p.z, vx: v.x, vz: v.z, speed: lead.car.speed, spread: 0 };
    }
    const p = a.view.root.position,
      q = b.view.root.position;
    return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, z: (p.z + q.z) / 2, vx: v.x, vz: v.z, speed: lead.car.speed, spread: this.gap };
  }
}
