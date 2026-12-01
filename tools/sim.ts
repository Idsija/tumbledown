// Headless driving bench: runs the real physics and car code with no picture, and prints numbers to tune by.
//   npx tsx tools/sim.ts            all tests
//   npx tsx tools/sim.ts lap        one test
import { initPhysics, addTerrainCollider, STEP } from '../src/physics';
import { buildTrack, WATER_LEVEL } from '../src/track/course';
import { Terrain } from '../src/world/terrain';
import { Car, DEFAULT_CAR, type CarSpec } from '../src/car/car';
import { emptyControls, type Controls } from '../src/controls';
import { autopilot } from '../src/game/autopilot';

const which = process.argv[2] ?? 'all';
const world = await initPhysics();
const track = buildTrack();
const terrain = new Terrain(track);
addTerrainCollider(world, terrain);

function newCar(spec: CarSpec = DEFAULT_CAR, i = 2) {
  const s = track.sample(i);
  return new Car(world, spec, s.x, terrain.heightAt(s.x, s.z) + 1, s.z, Math.atan2(s.tx, s.tz));
}
function run(car: Car, seconds: number, ctl: (t: number) => Controls, each?: (t: number) => void) {
  for (let t = 0; t < seconds; t += STEP) {
    car.update(STEP, ctl(t));
    world.step();
    car.snapshot();
    each?.(t);
  }
}
const kmh = (v: number) => (v * 3.6).toFixed(0);
const up = (car: Car) => {
  const q = car.body.rotation();
  return 1 - 2 * (q.x * q.x + q.z * q.z);
};
function remove(car: Car) {
  world.removeRigidBody(car.body);
}

// a flat test pad: the meadow is gentle, but for straight-line numbers use a long straight run along the start
if (which === 'all' || which === 'accel') {
  const car = newCar();
  run(car, 1.0, () => emptyControls()); // settle
  const y0 = car.body.translation().y;
  let t100 = -1;
  let maxV = 0;
  run(
    car,
    7,
    () => ({ ...emptyControls(), throttle: 1, steer: 0 }),
    (t) => {
      if (t100 < 0 && car.forwardSpeed > 100 / 3.6) t100 = t;
      maxV = Math.max(maxV, car.forwardSpeed);
    },
  );
  console.log(`accel: settle y ${y0.toFixed(2)}, 0-100 km/h ${t100.toFixed(2)} s, ${kmh(maxV)} km/h after 7 s`);
  let stopT = -1;
  run(
    car,
    4,
    () => ({ ...emptyControls(), brake: 1 }),
    (t) => {
      if (stopT < 0 && car.forwardSpeed < 0.5) stopT = t;
    },
  );
  console.log(`brake: stops in ${stopT.toFixed(2)} s`);
  remove(car);
}

if (which === 'all' || which === 'turn') {
  for (const v of [10, 18, 26]) {
    const car = newCar();
    run(car, 0.6, () => emptyControls());
    // get up to speed in a straight line, then full lock while holding speed
    run(car, 6, () => ({ ...emptyControls(), throttle: car.forwardSpeed < v ? 1 : 0 }));
    let yawSum = 0,
      slipMax = 0,
      minUp = 1;
    const p0 = car.body.translation();
    run(
      car,
      1.5,
      () => ({ ...emptyControls(), throttle: car.forwardSpeed < v ? 0.7 : 0.2, steer: 1 }),
      () => {
        yawSum += car.body.angvel().y * STEP;
        slipMax = Math.max(slipMax, Math.abs(car.slideAngle));
        minUp = Math.min(minUp, up(car));
      },
    );
    const p1 = car.body.translation();
    console.log(
      `turn at ${kmh(v)} km/h: ${((Math.abs(yawSum) * 180) / Math.PI).toFixed(0)}° in 1.5 s, speed now ${kmh(car.forwardSpeed)}, max slide ${((slipMax * 180) / Math.PI).toFixed(0)}°, min up ${minUp.toFixed(2)}, moved ${Math.hypot(p1.x - p0.x, p1.z - p0.z).toFixed(0)} m`,
    );
    remove(car);
  }
}

if (which === 'all' || which === 'drift') {
  const car = newCar();
  run(car, 0.6, () => emptyControls());
  run(car, 5, () => ({ ...emptyControls(), throttle: car.forwardSpeed < 24 ? 1 : 0 }));
  let slipMax = 0,
    yaw = 0;
  run(
    car,
    0.8,
    () => ({ ...emptyControls(), throttle: 1, steer: 1, handbrake: true }),
    () => {
      slipMax = Math.max(slipMax, Math.abs(car.slideAngle));
      yaw += car.body.angvel().y * STEP;
    },
  );
  const midSlip = car.slideAngle;
  // hold the drift with throttle and some steer, then let go and see it straighten out
  run(car, 1.0, () => ({ ...emptyControls(), throttle: 1, steer: 0.4 }), () => (yaw += car.body.angvel().y * STEP));
  const holdSlip = car.slideAngle;
  run(car, 1.5, () => ({ ...emptyControls(), throttle: 0.6 }));
  console.log(
    `drift: handbrake slide peak ${((slipMax * 180) / Math.PI).toFixed(0)}°, after handbrake ${((midSlip * 180) / Math.PI).toFixed(0)}°, holding ${((holdSlip * 180) / Math.PI).toFixed(0)}°, turned ${((Math.abs(yaw) * 180) / Math.PI).toFixed(0)}°, after letting go ${((car.slideAngle * 180) / Math.PI).toFixed(0)}° at ${kmh(car.forwardSpeed)} km/h, up ${up(car).toFixed(2)}`,
  );
  remove(car);
}

if (which === 'all' || which === 'lap') {
  const car = newCar();
  let t = 0,
    last = 2,
    laps = 0,
    lapT = 0,
    falls = 0,
    air = 0,
    maxAir = 0,
    minUp = 1,
    slideMax = 0,
    offRoad = 0,
    vmax = 0;
  const times: number[] = [];
  let lastSafe = 2;
  for (; t < 150 && laps < 3; t += STEP) {
    const c = autopilot(car, track);
    car.update(STEP, c);
    world.step();
    car.snapshot();
    lapT += STEP;
    const p = car.body.translation();
    const near = track.nearest(p.x, p.z, 40);
    vmax = Math.max(vmax, car.forwardSpeed);
    if (car.grounded === 0) {
      air += STEP;
      maxAir = Math.max(maxAir, air);
    } else air = 0;
    minUp = Math.min(minUp, up(car));
    slideMax = Math.max(slideMax, Math.abs(car.slideAngle));
    if (near) {
      if (Math.abs(near.lat) > track.sample(near.i).half + 0.5) offRoad += STEP;
      else lastSafe = near.i;
      const N = track.samples.length;
      if (last > N - 40 && near.i < 40) {
        times.push(lapT);
        lapT = 0;
        laps++;
      }
      last = near.i;
    }
    if (!near || p.y < WATER_LEVEL - 0.5) {
      falls++;
      const s = track.sample(lastSafe);
      car.place(s.x, terrain.heightAt(s.x, s.z) + 1, s.z, Math.atan2(s.tx, s.tz));
    }
  }
  console.log(
    `lap (autopilot): ${times.map((x) => x.toFixed(1) + ' s').join(', ')}; top ${kmh(vmax)} km/h, longest air ${maxAir.toFixed(2)} s, min up ${minUp.toFixed(2)}, max slide ${((slideMax * 180) / Math.PI).toFixed(0)}°, off road ${offRoad.toFixed(1)} s, falls ${falls}`,
  );
  remove(car);
}

if (which === 'all' || which === 'tip') {
  // a hard side hit: does it roll over, and does it come back onto its wheels by itself?
  const car = newCar();
  run(car, 0.8, () => emptyControls());
  car.body.applyImpulseAtPoint({ x: 0, y: 0, z: 0 }, car.body.translation(), true);
  const q = car.body.rotation();
  const rx = 2 * (q.x * q.y + q.w * q.z),
    rz = 2 * (q.y * q.z - q.w * q.x);
  // right vector of the car
  const right = { x: 1 - 2 * (q.y * q.y + q.z * q.z), y: rx, z: 2 * (q.x * q.z - q.w * q.y) };
  void rz;
  const t0 = car.body.translation();
  car.body.applyImpulseAtPoint({ x: right.x * 14000, y: 5000, z: right.z * 14000 }, { x: t0.x, y: t0.y + 0.5, z: t0.z }, true);
  let minUp = 1,
    backT = -1;
  run(
    car,
    6,
    () => emptyControls(),
    (t) => {
      const u = up(car);
      minUp = Math.min(minUp, u);
      if (minUp < 0.3 && backT < 0 && u > 0.9 && car.grounded >= 3) backT = t;
    },
  );
  console.log(`tip: lowest up ${minUp.toFixed(2)} (below 0 = on its roof), back on wheels after ${backT.toFixed(2)} s, final up ${up(car).toFixed(2)}`);
  remove(car);
}
