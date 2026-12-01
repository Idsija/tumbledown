// Headless match: four computer cars play whole matches with the real physics, camera and rules, and it prints
// how rounds went (how long, who went out how). npx tsx tools/match.ts [matches]
const g = globalThis as unknown as Record<string, unknown>;
g.location = { search: '' };
g.screen = { width: 1440, height: 900 };
g.matchMedia = () => ({ matches: false });
g.devicePixelRatio = 1;

const THREE = await import('three/webgpu');
const { initPhysics, addTerrainCollider, STEP } = await import('../src/physics');
const { buildTrack } = await import('../src/track/course');
const { Terrain } = await import('../src/world/terrain');
const { Match } = await import('../src/game/match');
const { CameraRig } = await import('../src/render/cameraRig');
const { emptyControls } = await import('../src/controls');
const { Weapons } = await import('../src/game/weapons');
const { Breakables } = await import('../src/world/breakables');

const matches = Number(process.argv[2] ?? 2);
const world = await initPhysics();
const track = buildTrack();
const terrain = new Terrain(track);
addTerrainCollider(world, terrain);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(24, 16 / 9, 2, 1200);
const rig = new CameraRig(camera, track);
const outs: string[] = [];
const lastHit: { t: number; how: string }[] = [];
const tally: Record<string, number> = {};
const count = (k: string) => (tally[k] = (tally[k] ?? 0) + 1);
let simT = 0;
const match = new Match(world, track, terrain, scene, {
  knockedOut: (r) => {
    const h = lastHit[r.id];
    const why = h && simT - h.t < 3 ? h.how : 'none';
    count(`out after ${why}`);
    outs.push(`${r.name} out at ${match.t.toFixed(1)}s (${r.lostT > 0 ? 'fell' : 'left the picture'}${why !== 'none' ? ', ' + why : ''})`);
  },
});
// weapons, with nothing breakable about (the scenery isn't built here)
const weapons = new Weapons(match, track, terrain, new Breakables(world), []);
weapons.events = {
  got: (_r, k) => count(`got ${k}`),
  fired: (_r, k) => count(`fired ${k}`),
  boom: (_x, _y, _z, _r, k) => count(`boom ${k}`),
  hit: (v, _b, how) => {
    count(`hit ${how}`);
    lastHit[v.id] = { t: simT, how };
  },
};
(match as unknown as { events: { roundStart?: () => void } }).events.roundStart = () => weapons.reset();
let played = 0;
match.start(0);
const f0 = match.focus()!;
rig.snap(f0.x, f0.y, f0.z);
const dt = 1 / 60;
let round = 0;
while (played < matches && simT < Number(process.env.SECS ?? 1800)) {
  const ctl = match.racers.map((r) => (r.alive ? match.controlsFor(r, () => emptyControls()) : emptyControls()));
  weapons.camYaw = rig.yaw;
  if (process.env.WEAPONS !== "0") weapons.step(STEP, ctl);
  for (const r of match.racers) if (r.alive) r.car.update(STEP, ctl[r.id]);
  world.step();
  for (const r of match.racers) r.car.snapshot();
  match.afterStep(STEP);
  for (const r of match.racers) if (r.alive) r.view.update(r.car, 1);
  const f = match.focus();
  rig.zoom = 1 - match.squeeze * 0.4;
  if (f) rig.update(dt, f.x, f.y, f.z, f.vx, f.vz, f.speed);
  camera.updateMatrixWorld();
  const before = match.state;
  match.frame(dt, camera);
  simT += dt;
  if (process.env.DEBUG && Math.round(simT * 60) % 120 === 0) {
    const L = match.leader();
    console.log(`${simT.toFixed(0)}s state=${match.state} t=${match.t.toFixed(1)} alive=${match.alive.length} lead=${L?.name} ` + match.racers.map((r) => { const p = r.view.root.position.clone().project(camera); return `${r.name}:${r.progress.toFixed(0)} spd ${r.car.speed.toFixed(0)} scr(${p.x.toFixed(2)},${p.y.toFixed(2)})`; }).join(' '));
  }
  if (before === 'race' && match.state === 'roundOver') {
    round++;
    console.log(`round ${match.round}: ${match.roundWinner?.name ?? 'nobody'} wins after ${match.t === 0 ? '' : ''}${outs.join('; ')}`);
    outs.length = 0;
  }
  if (before !== 'matchOver' && match.state === 'matchOver') {
    played++;
    console.log(`MATCH ${played}: ${match.matchWinner!.name} wins, points ${match.racers.map((r) => `${r.name} ${r.points}`).join(', ')}`);
  }
}
console.log(`simulated ${(simT / 60).toFixed(1)} min, ${round} rounds`);
console.log(Object.entries(tally).sort().map(([k, v]) => `${k}: ${v}`).join(', '));
