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
import { Weapons, WEAPONS } from './game/weapons';
import { WeaponArt } from './game/weaponArt';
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
      // a puff where it left the picture, and a knock you can hear
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        dust.emit(x + Math.cos(a) * 1.2, y + 0.2, z + Math.sin(a) * 1.2, Math.cos(a) * 6, 2.2, Math.sin(a) * 6, 1.0, 1.0, 0);
      }
      if (!menuOpen) {
        thump(r.human >= 0 ? 0.9 : 0.5);
        rig.bump(r.human >= 0 ? 0.6 : 0.25);
        if (match.state === 'race') hud.toast(`${names(r)} ${r.human >= 0 && match.humans === 1 ? 'are' : 'is'} out`, r.colour);
      }
    },
    roundStart: () => weapons.reset(),
  });

  // weapons: crates along the road, and what they hand out
  const weapons = new Weapons(match, track, terrain, breakables, bales.bodies);
  const weaponArt = new WeaponArt(terrain, weapons.crates, match.racers);
  view.scene.add(weaponArt.group);
  /** how much a thing at (x, z) matters to the picture: 1 in the middle, less further out */
  const nearFocus = (x: number, z: number) => {
    const p = rig.focus;
    return Math.max(0, 1 - Math.hypot(x - p.x, z - p.z) / 60);
  };
  weapons.events = {
    boom: (x, y, z, r, kind) => {
      boomFx(dust, x, y, z, r);
      if (kind !== 'fizzle') scorches.add(x, z, r, simT);
      trail.stamp(x, z, r * 0.7, 1);
      const k = nearFocus(x, z) * (kind === 'fizzle' ? 0.5 : 1);
      rig.bump(k * (menuOpen ? 0.25 : 0.7));
      if (!menuOpen) boom(0.35 + k * 0.65);
    },
    fired: (_r, kind) => {
      if (menuOpen) return;
      if (kind === 'rocket' || kind === 'mortar') launch();
      else if (kind === 'mine' || kind === 'oil') drop();
      else zap();
    },
    got: (r) => {
      if (!menuOpen && r.human >= 0) pickup();
    },
    hit: (v, by, how) => {
      if (menuOpen) return;
      if (how === 'ram' || how === 'magnet') clang();
      else if (how === 'oil' && v.human >= 0) squeal();
      if (how === 'ram' && by && match.state === 'race') hud.toast(`${names(by)} rammed ${names(v)}`, by.colour);
    },
  };
  breakables.onBreak = (p) => {
    const t = p.body.translation();
    const leaves = p.kind === 'tree';
    for (let i = 0; i < (leaves ? 10 : 5); i++)
      dust.emit(t.x, t.y + (leaves ? 3 + Math.random() * 2 : 0.5), t.z, (Math.random() - 0.5) * 4, 1.5, (Math.random() - 0.5) * 4, leaves ? 0.7 : 0.45, 1.1, leaves ? 1 : 0);
    if (!menuOpen) crack(0.3 + nearFocus(t.x, t.z) * 0.7);
  };
  const startMatch = (humans: number) => {
    menuOpen = humans === 0;
    breakables.reset();
    scorches.clear();
    hud.showMenu(menuOpen);
    match.start(humans);
    const f = match.focus();
    if (f) rig.snap(f.x, f.y, f.z);
  };
  const hud = new Hud(match, (n) => startMatch(n), () => {
    nextQualityChoice();
    location.reload();
  });
  hud.setQuality(qualityLabel(QUALITY_CHOICE));
  startMatch(0);
  hud.showMenu(true);

  const names = (r: Racer) => (r.human < 0 ? r.name : match.humans === 1 ? 'You' : `P${r.human + 1}`);
  // a tap on the picture after a match starts the next one
  view.renderer.domElement.addEventListener('pointerdown', () => {
    if (match.state === 'matchOver' && match.humans > 0) startMatch(match.humans);
  });

  // test hooks: a script can drive player 1 and set up scenes
  const w = window as unknown as Record<string, unknown>;
  let scripted: Controls | null = null;
  let topView = false;
  const human = (p: number) => (p === 0 && scripted ? scripted : readControls(p, match.humans >= 2));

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
      physicsStep();
      acc -= STEP;
    }
    const alpha = acc / STEP;
    for (const r of match.racers) if (r.alive) r.view.update(r.car, alpha);
    const f = match.focus();
    rig.zoom = 1 - match.squeeze * 0.4;
    if (f) rig.update(dt, f.x, f.y, f.z, f.vx, f.vz, f.speed);
    if (topView) {
      HAZE.near.value = 5000;
      HAZE.far.value = 6000;
      view.camera.far = 3000;
      view.camera.updateProjectionMatrix();
      view.camera.position.set(0, 760, 1);
      view.camera.lookAt(0, 0, 0);
    }
    view.camera.updateMatrixWorld();
    match.frame(dt, view.camera);
    // the car you hear: the first player's, or whoever leads when nobody (or nobody left) is playing
    const you = match.racers.find((r) => r.human === 0 && r.alive) ?? match.leader();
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
      updateAudio(dt, c.speed, match.state === 'race' || match.state === 'matchOver' ? c.throttle : 0.15, slip, c.grounded === 0);
    }
    dust.update(dt);
    trail.update(dt);

    // menus and rematch
    if (menuOpen) {
      if (wasPressed('Enter') || wasPressed('NumpadEnter') || wasPressed('Digit1')) startMatch(1);
      else if (wasPressed('Digit2')) startMatch(2);
    } else {
      if (match.state === 'matchOver' && (wasPressed('Enter') || wasPressed('Space') || padStartPressed())) startMatch(match.humans);
      if (wasPressed('Escape')) startMatch(0);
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
    hud.update(match, names);
    hud.setArms(match, (r) => {
      const a = weapons.state.arms[r.id];
      if (match.state !== 'race' && match.state !== 'countdown') return null;
      if (!a.kind) return null;
      return [WEAPONS[a.kind].name + (a.uses > 1 ? ` ×${a.uses}` : ''), WEAPONS[a.kind].colour];
    });
    for (let i = 0; i < 2; i++) {
      const r = match.racers.find((x) => x.human === i);
      const a = r && weapons.state.arms[r.id];
      const key = usesTouch() ? 'Fire' : match.humans >= 2 ? (i === 0 ? 'E' : '/') : 'E';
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
  $('loading').classList.add('gone');
  console.log(`[tumbledown] ${view.backend}, quality ${QUALITY.name} (${QUALITY_CHOICE}), track ${track.length.toFixed(0)} m`);
  (w as Record<string, unknown>).__ready = true;
}

boot().catch((e) => {
  console.error(e);
  $('loading').textContent = 'This browser cannot run Tumbledown: it needs WebGPU or WebGL 2.';
});
