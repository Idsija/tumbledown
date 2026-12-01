// The physics world: Rapier (Rust compiled to WebAssembly). One fixed step of 1/60 s; the picture is drawn between
// steps by blending the last two states, so motion stays smooth at any screen rate.

import RAPIER from '@dimforge/rapier3d-compat';
import type { Terrain } from './world/terrain';

export { RAPIER };

export const STEP = 1 / 60;
export const GRAVITY = 19; // m/s²: about twice the real thing, so cars land with weight instead of floating

export async function initPhysics() {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
  world.timestep = STEP;
  world.numSolverIterations = 6;
  return world;
}

/** Collision groups: 16 bits of "I am" and 16 bits of "I hit". */
export const GROUP = {
  ground: 0x0001,
  car: 0x0002,
  prop: 0x0004,
};
export const groups = (member: number, filter: number) => (member << 16) | filter;

export function addTerrainCollider(world: RAPIER.World, terrain: Terrain) {
  const n = terrain.n;
  // Rapier wants the heights column by column: index = ix * n + iz
  const hf = new Float32Array(n * n);
  for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) hf[ix * n + iz] = terrain.heights[iz * n + ix];
  const desc = RAPIER.ColliderDesc.heightfield(n - 1, n - 1, hf, { x: terrain.size, y: 1, z: terrain.size }, RAPIER.HeightFieldFlags.FIX_INTERNAL_EDGES)
    .setFriction(0.9)
    .setRestitution(0.05)
    .setCollisionGroups(groups(GROUP.ground, 0xffff));
  return world.createCollider(desc);
}
