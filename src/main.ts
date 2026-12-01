// Tumbledown: start-up and the frame loop.

import * as THREE from 'three/webgpu';
import { initPhysics, addTerrainCollider, STEP } from './physics';
import { View, HAZE } from './render/view';
import { CameraRig } from './render/cameraRig';
import { buildTrack, WATER_LEVEL } from './track/course';
import { Terrain } from './world/terrain';
import { buildGround, buildWater, makeFieldTexture } from './world/ground';
import { buildGrass, buildFlowers, Trail } from './world/grass';
import { placeTrees, buildTrees, buildBushesAndRocks } from './world/scenery';
import { Dust, SkidMarks } from './world/effects';
import { Windmill, buildFences, HayBales } from './world/props';
import { Birds } from './world/birds';
import { courseLayout } from './world/layout';
import { startAudio, toggleMute, updateAudio, thump } from './audio';
import type { Car as CarT } from './car/car';
import { Car, DEFAULT_CAR } from './car/car';
import { CarView, LIVERIES } from './car/carModel';
import { readControls, emptyControls, type Controls } from './input';
import { params, QUALITY } from './config';

const $ = (id: string) => document.getElementById(id)!;

async function boot() {
  const world = await initPhysics();
  const view = new View($('stage'));
  await view.init();

  const track = buildTrack();
  const terrain = new Terrain(track);
  addTerrainCollider(world, terrain);
  const field = makeFieldTexture(terrain);
  view.scene.add(buildGround(terrain, field));
  view.scene.add(buildWater(terrain, field));
  const trail = new Trail();
  const grassCenter = new THREE.Vector2();
  view.scene.add(buildGrass(terrain, field, trail, grassCenter));
  view.scene.add(buildFlowers(terrain, field, trail, grassCenter));
  const layout = courseLayout(track, terrain);
  view.scene.add(buildTrees(placeTrees(terrain, track, layout.clearings), world));
  view.scene.add(buildBushesAndRocks(terrain, track, world, layout.clearings));
  const W = layout.windmill;
  const windmill = new Windmill(W.x, W.y, W.z, W.facing, world);
  view.scene.add(windmill.root);
  view.scene.add(buildFences(terrain, track, world, layout.fences));
  const bales = new HayBales(layout.bales, world);
  view.scene.add(bales.mesh);
  const birds = new Birds(terrain, layout.birds);
  view.scene.add(birds.mesh);
  const dust = new Dust();
  const marks = new SkidMarks();
  view.scene.add(dust.mesh, marks.mesh);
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

  // the car on the start line
  const startPose = (i: number) => {
    const s = track.sample(i);
    return { x: s.x, y: terrain.heightAt(s.x, s.z) + 1.0, z: s.z, heading: Math.atan2(s.tx, s.tz) };
  };
  const p0 = startPose(2);
  const car = new Car(world, DEFAULT_CAR, p0.x, p0.y, p0.z, p0.heading);
  const carView = new CarView(DEFAULT_CAR, LIVERIES[0]);
  view.scene.add(carView.root);

  const rig = new CameraRig(view.camera, track);
  rig.snap(p0.x, p0.y, p0.z);

  // where the car last was safely on the road, to put it back after a fall
  let safeIndex = 2;
  let fallT = 0;
  let lastIndex = 2;
  let lapStart = performance.now();
  let lapCount = 0;
  let best = Infinity;
  let lastLap = 0;

  const reset = (i: number) => {
    const p = startPose(i);
    car.place(p.x, p.y, p.z, p.heading);
    fallT = 0;
  };

  // test hooks: a script can drive the car (window.__drive = {throttle, steer...}) and read its state
  const w = window as unknown as Record<string, unknown>;
  let scripted: Controls | null = null;
  let topView = false;
  /** tests: run the simulation ahead by some seconds without drawing */
  const simAhead = (seconds: number, c: Controls | null) => {
    for (let t = 0; t < seconds; t += STEP) {
      car.update(STEP, c ? { ...emptyControls(), ...c } : emptyControls());
      world.step();
      car.snapshot();
      for (const wh of car.wheels) if (wh.grounded) trail.stamp(wh.px, wh.pz, 0.62, 1);
      tyreEffects(car, 0);
      dust.update(STEP);
      bales.update();
    }
    const t = car.body.translation();
    rig.snap(t.x, t.y, t.z);
  };
  w.__game = {
    teleport: (i: number) => {
      reset(i);
      const t = car.body.translation();
      rig.snap(t.x, t.y, t.z);
    },
    simAhead, topView: (on: boolean) => (topView = on), car, track, terrain, world, view, rig, reset, setControls: (c: Controls | null) => (scripted = c ? { ...emptyControls(), ...c } : null) };

  let acc = 0;
  let last = performance.now();
  const speedEl = $('speed').querySelector('b')!;
  const lapsEl = $('laps');
  const fixedDt = params.get('fixed') === '1'; // tests: advance exactly one step per frame

  function frame(now: number) {
    let dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (fixedDt) dt = STEP;
    acc += dt;
    while (acc >= STEP) {
      const c = scripted ?? readControls();
      if (c.reset) reset(safeIndex);
      car.update(STEP, c);
      world.step();
      car.snapshot();
      acc -= STEP;
      for (const wh of car.wheels) if (wh.grounded) trail.stamp(wh.px, wh.pz, 0.62, 1);
      tyreEffects(car, 0);
      if (car.justLanded > 3.5) thump(Math.min(1, (car.justLanded - 2) / 10));

      // where are we on the road?
      const t = car.body.translation();
      const near = track.nearest(t.x, t.z, 40);
      if (near && Math.abs(near.lat) < track.sample(near.i).half + 0.5 && car.grounded >= 2) {
        safeIndex = near.i;
        // laps: crossing the start line forwards
        const N = track.samples.length;
        if (lastIndex > N - 40 && near.i < 40) {
          const lapT = (performance.now() - lapStart) / 1000;
          if (lapCount > 0) {
            lastLap = lapT;
            best = Math.min(best, lapT);
          }
          lapCount++;
          lapStart = performance.now();
        }
        lastIndex = near.i;
      }
      // in the lake or far off the land: back on the road after a moment
      const lost = t.y < WATER_LEVEL - 0.6 || !near || t.y < terrain.heightAt(t.x, t.z) - 4;
      fallT = lost ? fallT + STEP : 0;
      if (fallT > 1.2) reset(safeIndex);
    }
    const alpha = acc / STEP;
    carView.update(car, alpha);
    const v = car.body.linvel();
    rig.update(dt, carView.root.position.x, carView.root.position.y, carView.root.position.z, v.x, v.z, car.speed);
    if (topView) {
      HAZE.near.value = 5000;
      HAZE.far.value = 6000;
      view.camera.far = 3000;
      view.camera.updateProjectionMatrix();
      view.camera.position.set(0, 760, 1);
      view.camera.lookAt(0, 0, 0);
    }
    if (car.landing > 6) {
      rig.bump(Math.min(1, (car.landing - 6) / 10));
    }
    car.landing = 0;
    grassCenter.set(rig.focus.x, rig.focus.z);
    windmill.update(dt, 1);
    bales.update();
    const cp = carView.root.position;
    birds.update(dt, [{ x: cp.x, z: cp.z, speed: car.speed }]);
    let slip = 0;
    for (const wh of car.wheels) if (wh.grounded) slip = Math.max(slip, wh.slip);
    if (car.handbrake && car.speed > 4) slip = Math.max(slip, 0.6);
    updateAudio(dt, car.speed, car.throttle, slip, car.grounded === 0);
    dust.update(dt);
    trail.update(dt);
    view.render();

    speedEl.textContent = String(Math.round(Math.abs(car.forwardSpeed) * 3.6));
    const cur = lapCount > 0 ? (performance.now() - lapStart) / 1000 : 0;
    lapsEl.textContent = lapCount > 0 ? `Lap ${cur.toFixed(1)}s${lastLap ? `  ·  last ${lastLap.toFixed(2)}s` : ''}${best < Infinity ? `  ·  best ${best.toFixed(2)}s` : ''}` : '';
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  $('loading').classList.add('gone');
  console.log(`[tumbledown] ${view.backend}, quality ${QUALITY.name}, track ${track.length.toFixed(0)} m`);
  (w as Record<string, unknown>).__ready = true;
}

boot().catch((e) => {
  console.error(e);
  $('loading').textContent = 'This browser cannot run Tumbledown: it needs WebGPU or WebGL 2.';
});
