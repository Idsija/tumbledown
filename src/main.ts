// Tumbledown: start-up and the frame loop.

import * as THREE from 'three/webgpu';
import { initPhysics, addTerrainCollider, STEP } from './physics';
import { View, HAZE } from './render/view';
import { CameraRig } from './render/cameraRig';
import { buildTrack } from './track/course';
import { Terrain } from './world/terrain';
import { buildGround, buildWater, makeFieldTexture } from './world/ground';
import { GrassField, buildFlowers, Trail } from './world/grass';
import { placeTrees, buildTrees, buildBushesAndRocks } from './world/scenery';
import { Dust, SkidMarks } from './world/effects';
import { Breakables } from './world/breakables';
import { Scorches, boomFx } from './world/blasts';
import { Windmill, buildFences, buildLedges, HayBales } from './world/props';
import { Birds } from './world/birds';
import { courseLayout } from './world/layout';
import { startAudio, toggleMute, updateAudio, thump, boom, launch, drop, pickup, clang, zap, squeal, crack } from './audio';
import type { Car as CarT } from './car/car';
import { readControls, emptyControls, endControls, wasPressed, padStartPressed, usesTouch, type Controls } from './input';
import { params, QUALITY, QUALITY_CHOICE, nextQualityChoice, qualityLabel } from './config';
import { Match, type Racer } from './game/match';
import { Hud } from './game/hud';
import { Weapons, WEAPONS, type WeaponKind, type BoomKind } from './game/weapons';
import { WeaponArt } from './game/weaponArt';
import { Lobby, type LobbyView } from './game/lobby';
import { Session, newCode, cleanCode } from './net/session';
import { Replay, makeSnap, applyMatch, blendCar, blendBales, blendCam, CAR_FIELDS as CF } from './net/sync';
import { canGoOnline } from './net/link';
import { RAPIER } from './physics';
import { FrameMeter, AutoScaler } from './game/perf';

const $ = (id: string) => document.getElementById(id)!;

async function boot() {
  const world = await initPhysics();
  const view = new View($('stage'));
  await view.init();

  const track = buildTrack();
  const terrain = new Terrain(track);
  addTerrainCollider(world, terrain);
  const field = makeFieldTexture(terrain);
  const ground = buildGround(terrain, field);
  const water = buildWater(terrain, field);
  view.scene.add(ground, water);
  const trail = new Trail();
  const grassCenter = new THREE.Vector2();
  const grass = new GrassField(terrain, field, trail);
  const grassMesh = grass.group;
  const flowerMesh = buildFlowers(terrain, field, trail, grassCenter);
  view.scene.add(grassMesh, flowerMesh);
  const layout = courseLayout(track, terrain);
  // fences, trees and big rocks stand fixed until something knocks them loose
  const breakables = new Breakables(world);
  const trees = buildTrees(placeTrees(terrain, track, layout.clearings), world, breakables);
  const bushes = buildBushesAndRocks(terrain, track, world, layout.clearings, breakables);
  view.scene.add(trees, bushes);
  const W = layout.windmill;
  const windmill = new Windmill(W.x, W.y, W.z, W.facing, world);
  view.scene.add(windmill.root);
  view.scene.add(buildFences(terrain, track, world, layout.fences, breakables));
  view.scene.add(buildLedges(terrain, track, world, layout.cliffs, breakables));
  const bales = new HayBales(layout.bales, world);
  view.scene.add(bales.mesh);
  const birds = new Birds(terrain, layout.birds);
  view.scene.add(birds.mesh);
  const dust = new Dust();
  const marks = new SkidMarks();
  const scorches = new Scorches(terrain);
  view.scene.add(dust.mesh, marks.mesh, scorches.mesh);
  /** seconds of simulation, for things that fade */
  let simT = 0;
  // what the tyres throw up and leave behind, once per physics step
  const tyreEffects = (c: CarT, id: number) => {
    const v = c.body.linvel();
    const sp = c.speed;
    c.wheels.forEach((wh, k) => {
      const key = id * 4 + k;
      if (!wh.grounded) {
        marks.add(key, 0, 0, 0, 0, 0, 0);
        return;
      }
      const lat = terrain.fieldAt(wh.px, wh.pz, 1),
        half = terrain.fieldAt(wh.px, wh.pz, 2);
      const onRoad = lat < half + 0.3;
      const rear = !wh.front;
      const slide = Math.max(wh.slip, rear && c.handbrake && sp > 3 ? 0.8 : 0);
      marks.add(key, wh.px, wh.py, wh.pz, v.x, v.z, slide > 0.22 ? Math.min(1, slide * 1.2) * (onRoad ? 1 : 0.6) : 0);
      // a rally road throws up a trail of dust behind the rear wheels, more when sliding
      const rate = ((rear ? Math.max(0, (sp - 7) / 26) * 0.32 : 0) + slide * (rear ? 0.55 : 0.25)) * 2.2;
      let r = rate * (onRoad ? 1 : 0.45);
      while (Math.random() < r) {
        dust.emit(wh.px, wh.py + 0.2, wh.pz, -v.x * 0.15, 0.6, -v.z * 0.15, onRoad ? 0.55 + slide * 0.5 : 0.3, onRoad ? 1.6 : 0.7, onRoad ? 0 : 1);
        r -= 1;
      }
    });
    // a hard landing kicks up a ring of dust
    if (c.justLanded > 6) {
      const t = c.body.translation();
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        dust.emit(t.x + Math.cos(a) * 1.6, t.y - 0.4, t.z + Math.sin(a) * 1.6, Math.cos(a) * 4, 0.8, Math.sin(a) * 4, 0.8, 1.2, 0);
      }
    }
  };

  // sound starts on the first key or touch, as browsers ask; M mutes
  const wake = () => startAudio();
  addEventListener('keydown', (e) => {
    wake();
    if (e.code === 'KeyM') toggleMute();
  });
  addEventListener('pointerdown', wake);
  addEventListener('touchstart', wake, { passive: true });

  // the match: four cars, the computer driving all of them behind the menu until someone presses start
  const rig = new CameraRig(view.camera, track);
  let menuOpen = true;
  const match = new Match(world, track, terrain, view.scene, {
    knockedOut: (r, x, y, z) => {
      fx.out(r, x, y, z);
      tell(['out', r.id, x, y, z]);
    },
    roundStart: () => weapons.reset(),
  });

  // ---- online: the host's game is the real one; guests draw it from its snapshots ----
  let session: Session | null = null;
  /** this game is a guest's, drawing the host's */
  let guest = false;
  const replay = new Replay();
  /** what happened since the last snapshot, for the guests */
  const outbox: unknown[][] = [];
  const tell = (e: unknown[]) => {
    if (session?.role === 'host' && session.started) outbox.push(e);
  };
  const online = () => !!session && session.started;
  const mySlot = () => session?.mySlot ?? -1;
  /** is this car driven by someone at this screen? */
  const isMine = (r: Racer) => (online() ? r.id === mySlot() : r.human >= 0);

  // weapons: crates along the road, and what they hand out
  const weapons = new Weapons(match, track, terrain, breakables, bales.bodies);
  const weaponArt = new WeaponArt(terrain, weapons.crates, match.racers);
  view.scene.add(weaponArt.group);
  /** how much a thing at (x, z) matters to the picture: 1 in the middle, less further out */
  const nearFocus = (x: number, z: number) => {
    const p = rig.focus;
    return Math.max(0, 1 - Math.hypot(x - p.x, z - p.z) / 60);
  };
  // what things look and sound like when they happen: the same on the host and, replayed, on a guest
  const fx = {
    out: (r: Racer, x: number, y: number, z: number) => {
      // a puff where it left the picture, and a knock you can hear
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        dust.emit(x + Math.cos(a) * 1.2, y + 0.2, z + Math.sin(a) * 1.2, Math.cos(a) * 6, 2.2, Math.sin(a) * 6, 1.0, 1.0, 0);
      }
      if (!menuOpen) {
        thump(isMine(r) ? 0.9 : 0.5);
        rig.bump(isMine(r) ? 0.6 : 0.25);
        if (match.state === 'race') hud.toast(`${names(r)} ${names(r) === 'You' ? 'are' : 'is'} out`, r.colour);
      }
    },
    boom: (x: number, y: number, z: number, r: number, kind: BoomKind) => {
      boomFx(dust, x, y, z, r);
      if (kind !== 'fizzle') scorches.add(x, z, r, simT);
      trail.stamp(x, z, r * 0.7, 1);
      const k = nearFocus(x, z) * (kind === 'fizzle' ? 0.5 : 1);
      rig.bump(k * (menuOpen ? 0.25 : 0.7));
      if (!menuOpen) boom(0.35 + k * 0.65);
    },
    fired: (kind: WeaponKind) => {
      if (menuOpen) return;
      if (kind === 'rocket' || kind === 'mortar') launch();
      else if (kind === 'mine' || kind === 'oil') drop();
      else zap();
    },
    got: (r: Racer) => {
      if (!menuOpen && isMine(r)) pickup();
    },
    hit: (v: Racer, by: Racer | null, how: string) => {
      if (menuOpen) return;
      if (how === 'ram' || how === 'magnet') clang();
      else if (how === 'oil' && isMine(v)) squeal();
      if (how === 'ram' && by && match.state === 'race') hud.toast(`${names(by)} rammed ${names(v)}`, by.colour);
    },
  };
  weapons.events = {
    boom: (x, y, z, r, kind) => {
      fx.boom(x, y, z, r, kind);
      tell(['boom', x, y, z, r, kind]);
    },
    fired: (r, kind) => {
      fx.fired(kind);
      tell(['fire', r.id, kind]);
    },
    got: (r, kind) => {
      fx.got(r);
      tell(['got', r.id, kind]);
    },
    hit: (v, by, how) => {
      fx.hit(v, by, how);
      tell(['hit', v.id, by ? by.id : -1, how]);
    },
  };
  breakables.onBreak = (p, e) => {
    const t = p.body.translation();
    const leaves = p.kind === 'tree';
    for (let i = 0; i < (leaves ? 10 : 5); i++)
      dust.emit(t.x, t.y + (leaves ? 3 + Math.random() * 2 : 0.5), t.z, (Math.random() - 0.5) * 4, 1.5, (Math.random() - 0.5) * 4, leaves ? 0.7 : 0.45, 1.1, leaves ? 1 : 0);
    if (!menuOpen) crack(0.3 + nearFocus(t.x, t.z) * 0.7);
    tell(['brk', e.id, e.vx, e.vy, e.vz, e.ax, e.ay, e.az]);
  };
  /** a guest: play back one thing that happened in the host's game */
  const replayEvent = (e: unknown[]) => {
    const n = (i: number) => e[i] as number;
    const racer = (i: number) => match.racers[n(i)];
    switch (e[0]) {
      case 'out':
        fx.out(racer(1), n(2), n(3), n(4));
        break;
      case 'boom':
        fx.boom(n(1), n(2), n(3), n(4), e[5] as BoomKind);
        break;
      case 'fire':
        fx.fired(e[2] as WeaponKind);
        break;
      case 'got':
        fx.got(racer(1));
        break;
      case 'hit':
        fx.hit(racer(1), n(2) >= 0 ? racer(2) : null, e[3] as string);
        break;
      case 'brk':
        breakables.apply({ id: n(1), vx: n(2), vy: n(3), vz: n(4), ax: n(5), ay: n(6), az: n(7) });
        break;
      case 'new':
        breakables.reset();
        scorches.clear();
        break;
    }
  };

  const startMatch = (humans: number) => {
    menuOpen = humans === 0;
    breakables.reset();
    scorches.clear();
    hud.showMenu(menuOpen);
    // online, the host starts the cars of everyone seated; the rule judges the picture at one shape for all
    const host = session?.role === 'host' && session.started && humans > 0;
    match.ruleAspect = host ? 16 / 9 : 0;
    match.start(humans, host ? session!.seats.map((x) => x.slot) : undefined);
    tell(['new']);
    const f = match.focus();
    if (f) rig.snap(f.x, f.y, f.z);
  };
  const hud = new Hud(
    match,
    (n) => startMatch(n),
    () => {
      nextQualityChoice();
      location.reload();
    },
    () => openLobby(),
  );
  hud.setQuality(qualityLabel(QUALITY_CHOICE));
  startMatch(0);
  hud.showMenu(true);

  const names = (r: Racer) => {
    if (online()) return r.id === mySlot() ? 'You' : r.name;
    return r.human < 0 ? r.name : match.humans === 1 ? 'You' : `P${r.human + 1}`;
  };
  // a tap on the picture after a match starts the next one (online, only the host can)
  view.renderer.domElement.addEventListener('pointerdown', () => {
    if (!guest && match.state === 'matchOver' && match.humans > 0) startMatch(match.humans);
  });

  // ---- the online panel ----
  const SITE = 'https://idsija.github.io/tumbledown/';
  const joinLink = (code: string) => {
    // on the game's own site (or a test server) the link points here; anywhere else, at the site
    const own = /github\.io$|^localhost$|^127\.|^192\.168\.|^10\./.test(location.hostname);
    return (own ? location.origin + location.pathname + location.search : SITE) + '#' + code;
  };
  const lobby = new Lobby({
    host: () => void hostGame(),
    join: (code) => void joinGame(cleanCode(code)),
    start: () => startOnline(),
    back: () => leaveOnline(),
  });
  const renderLobby = (extra: Partial<LobbyView> = {}) => {
    if (!session) return lobby.render({ mode: 'choose', ...extra });
    const s = session;
    const cars = match.racers.map((r) => {
      const seat = s.seats.find((x) => x.slot === r.id);
      const you = !!seat && seat.id === s.link.selfId;
      return { colour: r.colour, name: r.name, you, who: you ? 'you' : seat ? (r.id === 0 ? 'host' : 'a friend') : 'computer' };
    });
    lobby.render({ mode: s.role, code: s.code, link: joinLink(s.code), cars, ...extra });
  };
  const openLobby = (extra: Partial<LobbyView> = {}) => {
    hud.showMenu(true);
    hud.menu.classList.add('gone');
    lobby.show(true);
    if (!canGoOnline()) lobby.render({ mode: 'error', message: `This page can't reach other players. Online play works on the website: ${SITE}` });
    else renderLobby(extra);
  };
  const closeLobby = () => {
    lobby.show(false);
    hud.showMenu(menuOpen);
  };
  const hostGame = async () => {
    lobby.render({ mode: 'connecting', message: 'Opening a game…' });
    try {
      const s = await Session.host(newCode());
      session = s;
      s.events = {
        seats: () => {
          if (s.started) {
            // someone joined a game under way: they take over a computer's car
            for (const r of match.racers) r.human = s.seats.some((x) => x.slot === r.id) ? r.id : -1;
            match.humans = s.seats.length;
          }
          if (lobby.open) renderLobby();
        },
        left: (slot) => {
          const r = match.racers[slot];
          r.human = -1;
          match.humans = s.seats.length;
          if (s.started && !menuOpen) hud.toast(`${r.name} left; the computer drives`, r.colour);
        },
      };
      renderLobby();
    } catch (e) {
      console.error(e);
      lobby.render({ mode: 'error', message: 'Could not open a game. Check the internet connection and try again.' });
    }
  };
  let joinWait = 0;
  const joinGame = async (code: string) => {
    if (code.length !== 5) return;
    openLobby();
    lobby.render({ mode: 'connecting', message: `Joining game ${code}…` });
    try {
      const s = await Session.join(code);
      session = s;
      joinWait = 15;
      s.events = {
        seats: () => {
          joinWait = 0;
          if (!s.started && guest) exitGuest(true);
          if (lobby.open) renderLobby();
        },
        started: () => enterGuest(),
        snap: (raw) => replay.push(raw),
        over: (why) => leaveOnline(why),
      };
    } catch (e) {
      console.error(e);
      lobby.render({ mode: 'error', message: 'Could not reach that game. Check the internet connection and try again.' });
    }
  };
  const startOnline = () => {
    if (!session || session.role !== 'host') return;
    session.start();
    lobby.show(false);
    startMatch(session.seats.length);
  };
  const leaveOnline = (why?: string) => {
    const was = session;
    session?.leave();
    session = null;
    match.ruleAspect = 0;
    if (guest) exitGuest(false);
    else if (was?.started) startMatch(0);
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    if (why) openLobby({ mode: 'error', message: why });
    else if (was) openLobby();
    else closeLobby();
  };
  // the host went back to the lobby, or ended: a guest stops drawing the host's game
  const setCarsKinematic = (on: boolean) => {
    const type = on ? RAPIER.RigidBodyType.KinematicPositionBased : RAPIER.RigidBodyType.Dynamic;
    for (const r of match.racers) {
      r.car.body.setBodyType(type, true);
      r.car.body.setEnabled(true);
    }
    for (const b of bales.bodies) b.setBodyType(type, true);
  };
  const enterGuest = () => {
    guest = true;
    replay.forget();
    setCarsKinematic(true);
    breakables.reset();
    scorches.clear();
    weapons.reset();
    menuOpen = false;
    lobby.show(false);
    hud.showMenu(false);
  };
  const exitGuest = (toLobby: boolean) => {
    guest = false;
    setCarsKinematic(false);
    for (const r of match.racers) r.car.gripScale = 1;
    startMatch(0);
    if (toLobby) openLobby();
  };

  // test hooks: a script can drive player 1 and set up scenes
  const w = window as unknown as Record<string, unknown>;
  let scripted: Controls | null = null;
  let topView = false;
  const human = (p: number) => {
    if (p === 0 && scripted) return scripted;
    if (session?.role === 'host' && session.started) return p === 0 ? readControls(0, false) : session.controls(p);
    return readControls(p, match.humans >= 2);
  };

  const ctl: Controls[] = [];
  const physicsStep = () => {
    simT += STEP;
    // what each driver asks for; a person who is out still steers a bomb sight
    for (const r of match.racers) ctl[r.id] = r.alive ? match.controlsFor(r, human) : r.human >= 0 ? human(r.human) : emptyControls();
    weapons.step(STEP, ctl);
    for (const r of match.racers) if (r.alive) r.car.update(STEP, ctl[r.id]);
    world.step();
    breakables.carHits(
      match.alive.map((r) => {
        const t = r.car.body.translation(),
          v = r.car.body.linvel();
        return { x: t.x, z: t.z, vx: v.x, vz: v.z, speed: r.car.speed, ram: weapons.state.arms[r.id].ramT > 0, collider: r.car.collider };
      }),
    );
    for (const r of match.racers) {
      r.car.snapshot();
      if (!r.alive) continue;
      for (const wh of r.car.wheels) if (wh.grounded) trail.stamp(wh.px, wh.pz, 0.62, 1);
      if (match.state !== 'countdown') tyreEffects(r.car, r.id);
      if (r.car.justLanded > 3.5 && (r.human >= 0 || (match.humans === 0 && r === match.leader()))) thump(Math.min(1, (r.car.justLanded - 2) / 10));
    }
    match.afterStep(STEP);
    // the host: thirty snapshots a second for the guests
    if (session?.role === 'host' && session.started) {
      snapT -= STEP;
      if (snapT <= 0) {
        snapT = 1 / 30;
        session.sendSnap(makeSnap(simT, match, weapons, rig, bales.bodies, outbox.splice(0)));
      }
    }
  };
  let snapT = 0;

  // ---- a guest's game: the host's drawn from snapshots ----
  let sendT = 0;
  const latch = { fire: false, reset: false };
  let myControls = emptyControls();
  const guestStep = () => {
    simT += STEP;
    // loose fence rails and stones still tumble here, against where the host's cars are
    world.step();
    const c = scripted ?? readControls(0, false);
    myControls = c;
    if (c.fire) latch.fire = true;
    if (c.reset) latch.reset = true;
    sendT -= STEP;
    if (sendT <= 0 && session) {
      sendT = 1 / 30;
      session.sendControls({ ...c, fire: c.fire || latch.fire, reset: c.reset || latch.reset });
      latch.fire = latch.reset = false;
    }
  };
  const wheelAt = new THREE.Vector3();
  const carQ = new THREE.Quaternion();
  const guestFrame = (dt: number) => {
    if (!replay.ready) return null;
    const { a, b, u, due } = replay.frame();
    applyMatch(match, a);
    Object.assign(weapons.state, a.w);
    for (const s of due) for (const e of s.e) replayEvent(e);
    match.racers.forEach((r, i) => {
      if (!a.c[i] || !b.c[i]) return;
      const c = blendCar(a.c[i], b.c[i], u);
      const car = r.car;
      const p = { x: c[CF.x], y: c[CF.x + 1], z: c[CF.x + 2] },
        q = { x: c[CF.qx], y: c[CF.qx + 1], z: c[CF.qx + 2], w: c[CF.qx + 3] };
      car.curr = { p, q };
      car.prev = car.curr;
      car.steer = c[CF.steer];
      car.braking = c[CF.braking];
      car.handbrake = c[CF.hb] === 1;
      car.speed = c[CF.speed];
      car.wheels.forEach((wh, k) => {
        wh.drop = c[CF.drop + k] ?? wh.drop;
        wh.spin += (car.speed / car.spec.radius) * dt;
      });
      car.body.setNextKinematicTranslation(p);
      car.body.setNextKinematicRotation(q);
      r.view.root.visible = r.alive;
      if (!r.alive) return;
      r.view.update(car, 1);
      // tyres: dust, marks and pressed grass, worked out from where the wheels must be
      const slide = c[CF.slide] + (car.handbrake && car.speed > 3 ? 0.6 : 0);
      carQ.set(q.x, q.y, q.z, q.w);
      const vx = c[CF.vx],
        vz = c[CF.vz];
      car.wheels.forEach((wh, k) => {
        wheelAt.set(wh.lx, 0, wh.lz).applyQuaternion(carQ).add(p as THREE.Vector3Like);
        const gy = terrain.heightAt(wheelAt.x, wheelAt.z);
        if (p.y - gy > 1.4) return marks.add(r.id * 4 + k, 0, 0, 0, 0, 0, 0);
        trail.stamp(wheelAt.x, wheelAt.z, 0.62, 1);
        const lat = terrain.fieldAt(wheelAt.x, wheelAt.z, 1),
          half = terrain.fieldAt(wheelAt.x, wheelAt.z, 2);
        const onRoad = lat < half + 0.3;
        marks.add(r.id * 4 + k, wheelAt.x, gy, wheelAt.z, vx, vz, slide > 0.22 ? Math.min(1, slide * 1.2) * (onRoad ? 1 : 0.6) : 0);
        if (wh.front || match.state === 'countdown') return;
        let rate = ((Math.max(0, (car.speed - 7) / 26) * 0.32 + slide * 0.55) * 2.2 * dt * 60) * (onRoad ? 1 : 0.45);
        while (Math.random() < rate) {
          dust.emit(wheelAt.x, gy + 0.2, wheelAt.z, -vx * 0.15, 0.6, -vz * 0.15, onRoad ? 0.55 + slide * 0.5 : 0.3, onRoad ? 1.6 : 0.7, onRoad ? 0 : 1);
          rate -= 1;
        }
      });
    });
    const bb = blendBales(a.b, b.b, u);
    bales.bodies.forEach((body, i) => {
      if (bb.length < i * 7 + 7) return;
      body.setNextKinematicTranslation({ x: bb[i * 7], y: bb[i * 7 + 1], z: bb[i * 7 + 2] });
      body.setNextKinematicRotation({ x: bb[i * 7 + 3], y: bb[i * 7 + 4], z: bb[i * 7 + 5], w: bb[i * 7 + 6] });
    });
    rig.show(dt, blendCam(a.cam, b.cam, u));
    return rig.focus;
  };

  /** tests: run the simulation ahead by some seconds without drawing */
  const simAhead = (seconds: number, c: Controls | null) => {
    const keep = scripted;
    if (c) scripted = { ...emptyControls(), ...c };
    for (let t = 0; t < seconds; t += STEP) {
      physicsStep();
      dust.update(STEP);
      bales.update();
    }
    scripted = keep;
    const f = match.focus();
    if (f) rig.snap(f.x, f.y, f.z);
  };
  /** tests: switch parts of the scene off to see what they cost */
  let postOff = false;
  const toggle = (off: string[], hide: boolean) => {
    const parts: Record<string, THREE.Object3D> = { grass: grassMesh, flowers: flowerMesh, trees, bushes, ground, water };
    for (const k of off) if (parts[k]) parts[k].visible = !hide;
    if (off.includes('shadows')) view.renderer.shadowMap.enabled = !hide;
    if (off.includes('post')) postOff = hide;
  };
  w.__game = {
    toggle,
    /** start a match with this many people, lined up at road sample i, skipping the countdown */
    play: (humans: number, i = 2) => {
      startMatch(humans);
      match.debugGrid(i);
      const f = match.focus();
      if (f) rig.snap(f.x, f.y, f.z);
    },
    teleport: (i: number) => {
      match.debugGrid(i);
      const f = match.focus();
      if (f) rig.snap(f.x, f.y, f.z);
    },
    simAhead, topView: (on: boolean) => (topView = on), match, track, terrain, world, view, rig, grass, weapons, breakables,
    online: { host: () => hostGame(), join: (c: string) => joinGame(c), start: () => startOnline(), leave: () => leaveOnline(), session: () => session, guest: () => guest },
    get car() {
      return match.racers[0].car;
    },
    setControls: (c: Controls | null) => (scripted = c ? { ...emptyControls(), ...c } : null),
  };

  // keeping the frame rate up
  const meter = new FrameMeter();
  const scaler = new AutoScaler();
  const auto = QUALITY_CHOICE === 'auto';
  if (auto) {
    // start a step down from the most this level allows, and climb if there's room
    scaler.scale = devicePixelRatio > 1.6 ? 0.75 : 1;
    view.setScale(scaler.scale);
  }
  let hudT = 0;

  let acc = 0;
  let last = performance.now();
  const fixedDt = params.get('fixed') === '1'; // tests: advance exactly one step per frame
  const fwd = new THREE.Vector3();

  function frame(now: number) {
    const rawMs = now - last;
    let dt = Math.min(0.1, rawMs / 1000);
    last = now;
    if (fixedDt) dt = STEP;
    meter.tick(rawMs);
    acc += dt;
    while (acc >= STEP) {
      if (guest) guestStep();
      else physicsStep();
      acc -= STEP;
    }
    session?.tick(dt);
    if (joinWait > 0 && (joinWait -= dt) <= 0 && session && !session.hostId)
      lobby.render({ mode: 'error', message: `Can't find game ${session.code}. Check the code, or ask the host for a new link.` });
    const alpha = acc / STEP;
    let f: { x: number; z: number } | null = null;
    if (guest) f = guestFrame(dt);
    else {
      for (const r of match.racers) if (r.alive) r.view.update(r.car, alpha);
      const mf = match.focus();
      f = mf;
      rig.zoom = 1 - match.squeeze * 0.4;
      if (mf) rig.update(dt, mf.x, mf.y, mf.z, mf.vx, mf.vz, mf.speed);
    }
    if (topView) {
      HAZE.near.value = 5000;
      HAZE.far.value = 6000;
      view.camera.far = 3000;
      view.camera.updateProjectionMatrix();
      view.camera.position.set(0, 760, 1);
      view.camera.lookAt(0, 0, 0);
    }
    view.camera.updateMatrixWorld();
    if (!guest) match.frame(dt, view.camera);
    // the car you hear: the first player's, or whoever leads when nobody (or nobody left) is playing
    const me = online() ? match.racers[mySlot()] : match.racers.find((r) => r.human === 0);
    const you = (me && me.alive ? me : null) ?? match.leader();
    for (const r of match.racers) {
      if (r.car.landing > 6 && (r === you || match.humans === 0)) rig.bump(Math.min(1, (r.car.landing - 6) / 10) * (r === you ? 1 : 0.4));
      r.car.landing = 0;
    }
    // the grass square sits a little ahead of the framed point, where more of the picture is
    fwd.set(Math.sin(rig.yaw), 0, Math.cos(rig.yaw));
    grassCenter.set(rig.focus.x + fwd.x * 6, rig.focus.z + fwd.z * 6);
    grass.update(view.camera, grassCenter);
    windmill.update(dt, 1);
    bales.update();
    breakables.update(simT);
    scorches.update(simT);
    weapons.camYaw = rig.yaw;
    weaponArt.draw(weapons.state, match.racers, f, dt, dust);
    birds.update(
      dt,
      match.alive.map((r) => {
        const p = r.view.root.position;
        return { x: p.x, z: p.z, speed: r.car.speed };
      }),
    );
    if (you) {
      const c = you.car;
      let slip = 0;
      for (const wh of c.wheels) if (wh.grounded) slip = Math.max(slip, wh.slip);
      if (c.handbrake && c.speed > 4) slip = Math.max(slip, 0.6);
      const throttle = guest ? (you === me ? myControls.throttle : 0.6) : c.throttle;
      if (guest) slip = Math.max(slip, 0);
      updateAudio(dt, c.speed, match.state === 'race' || match.state === 'matchOver' ? throttle : 0.15, slip, !guest && c.grounded === 0);
    }
    dust.update(dt);
    trail.update(dt);

    // menus and rematch
    if (lobby.open) {
      if (wasPressed('Escape')) leaveOnline();
    } else if (menuOpen) {
      if (wasPressed('Enter') || wasPressed('NumpadEnter') || wasPressed('Digit1')) startMatch(1);
      else if (wasPressed('Digit2')) startMatch(2);
    } else if (guest) {
      if (wasPressed('Escape')) leaveOnline();
    } else {
      if (match.state === 'matchOver' && (wasPressed('Enter') || wasPressed('Space') || padStartPressed())) startMatch(match.humans);
      if (wasPressed('Escape')) {
        if (session?.role === 'host' && session.started) {
          // the host goes back to the lobby, and takes everyone with them
          session.stop();
          startMatch(0);
          openLobby();
        } else startMatch(0);
      }
    }
    endControls();

    // Auto quality: trade resolution and grass for frame rate
    if (auto && scaler.update(dt, meter.ms)) {
      view.setScale(scaler.scale);
      grass.setDensity(scaler.density);
      flowerMesh.userData.setDensity(scaler.density);
    }
    hudT -= dt;
    if (hudT <= 0) {
      hudT = 0.5;
      hud.setFps(meter.fps, auto ? scaler.scale : 1);
    }
    hud.rematchHint = guest ? 'The host starts the rematch' : 'Press Enter or tap for a rematch';
    hud.update(match, names);
    hud.setArms(match, (r) => {
      const a = weapons.state.arms[r.id];
      if (match.state !== 'race' && match.state !== 'countdown') return null;
      if (!a.kind) return null;
      return [WEAPONS[a.kind].name + (a.uses > 1 ? ` ×${a.uses}` : ''), WEAPONS[a.kind].colour];
    });
    for (let i = 0; i < 2; i++) {
      const r = online() ? (i === 0 ? match.racers[mySlot()] : undefined) : match.racers.find((x) => x.human === i);
      const a = r && weapons.state.arms[r.id];
      const key = usesTouch() ? 'Fire' : match.humans >= 2 && !online() ? (i === 0 ? 'E' : '/') : 'E';
      if (!r || !a || menuOpen || match.state !== 'race') hud.setHeld(i, null);
      else if (a.aimOn) hud.setHeld(i, a.cool > 0 ? `Bomb in ${Math.ceil(a.cool)}` : `Steer the sight · ${key} drops a bomb`, r.colour);
      else if (a.kind) hud.setHeld(i, `${WEAPONS[a.kind].name}${a.uses > 1 ? ` ×${a.uses}` : ''} · ${key} to fire`, WEAPONS[a.kind].colour);
      else hud.setHeld(i, null);
    }

    if (postOff) view.renderer.render(view.scene, view.camera);
    else view.render();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  // a link with a game's code in it joins that game
  const fromHash = () => {
    const code = cleanCode(location.hash.slice(1));
    if (code.length === 5 && !session) void joinGame(code);
  };
  addEventListener('hashchange', fromHash);
  fromHash();
  $('loading').classList.add('gone');
  console.log(`[tumbledown] ${view.backend}, quality ${QUALITY.name} (${QUALITY_CHOICE}), track ${track.length.toFixed(0)} m`);
  (w as Record<string, unknown>).__ready = true;
}

boot().catch((e) => {
  console.error(e);
  $('loading').textContent = 'This browser cannot run Tumbledown: it needs WebGPU or WebGL 2.';
});
