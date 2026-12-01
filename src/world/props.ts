// Things built by people: a windmill turning on the plateau, post-and-rail fences on the outside of a few bends,
// and round hay bales in the meadow that cars can shove about (they are real physics bodies).

import * as THREE from 'three/webgpu';
import { color, mix, positionLocal, sin, atan, smoothstep, instanceIndex, hash, abs, float } from 'three/tsl';
import { ToonMaterial, toon } from '../render/lighting';
import type { Terrain } from './terrain';
import type { Track } from '../track/track';
import { RAPIER, GROUP, groups } from '../physics';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

export class Windmill {
  readonly root = new THREE.Group();
  private sails = new THREE.Group();
  constructor(x: number, y: number, z: number, facing: number, world: RAPIER.World) {
    const wall = toon(0xf4ead8);
    const cap = toon(0xc8684e);
    const wood = toon(0x8a5d45);
    const sailMat = toon(0xfff6e8);
    const add = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D = this.root) => {
      const mesh = new THREE.Mesh(g, m);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };
    // a tapering eight-sided tower on a stone foot, with a door and a window
    add(new THREE.CylinderGeometry(3.4, 3.8, 1.2, 8), toon(0xc9b2a2)).position.y = 0.4;
    add(new THREE.CylinderGeometry(2.3, 3.3, 9, 8), wall).position.y = 5.5;
    add(new THREE.ConeGeometry(2.9, 2.8, 8), cap).position.y = 11.4;
    const door = add(new THREE.BoxGeometry(1.2, 2.0, 0.3), wood);
    door.position.set(0, 1.9, 3.25);
    const win = add(new THREE.BoxGeometry(0.8, 0.8, 0.3), toon(0x3c3550));
    win.position.set(0, 6.5, 2.55);
    // the sails: four lattice blades on a hub, turning in the wind
    this.sails.position.set(0, 10.2, 3.0);
    add(new THREE.CylinderGeometry(0.35, 0.35, 0.9, 10).rotateX(Math.PI / 2), wood, this.sails);
    for (let i = 0; i < 4; i++) {
      const arm = new THREE.Group();
      arm.rotation.z = (i * Math.PI) / 2;
      add(new THREE.BoxGeometry(0.25, 7.2, 0.18), wood, arm).position.y = 3.6;
      const blade = add(new THREE.BoxGeometry(1.5, 5.6, 0.08), sailMat, arm);
      blade.position.set(0.85, 4.2, 0);
      for (let k = 0; k < 5; k++) add(new THREE.BoxGeometry(1.6, 0.08, 0.12), wood, arm).position.set(0.85, 1.8 + k * 1.2, 0.06);
      this.sails.add(arm);
    }
    this.root.add(this.sails);
    this.root.position.set(x, y, z);
    this.root.rotation.y = facing;
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, y + 5, z));
    world.createCollider(RAPIER.ColliderDesc.cylinder(5, 3.4).setCollisionGroups(groups(GROUP.prop, 0xffff)), body);
  }
  update(dt: number, wind: number) {
    this.sails.rotation.z -= dt * 0.55 * wind;
  }
}

/** Post-and-rail fences on the outside of chosen stretches of road (from sample a to sample b), `out` metres beyond
 * the edge, on the given side (1 right, -1 left). */
export function buildFences(terrain: Terrain, track: Track, world: RAPIER.World, runs: { a: number; b: number; side: number; out: number }[]) {
  const posts: THREE.Matrix4[] = [],
    rails: THREE.Matrix4[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  for (const r of runs) {
    let prev: THREE.Vector3 | null = null;
    for (let i = r.a; i <= r.b; i += 3) {
      const s = track.sample(i);
      const off = s.half + r.out;
      const x = s.x + s.rx * off * r.side,
        z = s.z + s.rz * off * r.side;
      const y = terrain.heightAt(x, z);
      const p = new THREE.Vector3(x, y, z);
      posts.push(new THREE.Matrix4().compose(p.clone().add(new THREE.Vector3(0, 0.55, 0)), new THREE.Quaternion().setFromAxisAngle(up, Math.atan2(s.tx, s.tz)), new THREE.Vector3(1, 1, 1)));
      if (prev) {
        const mid = prev.clone().add(p).multiplyScalar(0.5);
        const d = p.clone().sub(prev);
        const len = d.length();
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), d.clone().normalize());
        for (const h of [0.45, 0.85]) rails.push(new THREE.Matrix4().compose(mid.clone().add(new THREE.Vector3(0, h, 0)), q, new THREE.Vector3(len, 1, 1)));
        // a collider along the segment
        const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(mid.x, mid.y + 0.6, mid.z).setRotation(q));
        world.createCollider(RAPIER.ColliderDesc.cuboid(len / 2, 0.6, 0.12).setFriction(0.3).setRestitution(0.3).setCollisionGroups(groups(GROUP.prop, 0xffff)), body);
      }
      prev = p;
    }
  }
  const g = new THREE.Group();
  const wood = new ToonMaterial();
  wood.colorNode = mix(color(0xb98a66), color(0xe0bf98), (hash(instanceIndex) as N).mul(0.6)) as N;
  const postGeo = new THREE.BoxGeometry(0.28, 1.3, 0.28);
  const railGeo = new THREE.BoxGeometry(1, 0.2, 0.12);
  for (const [geo, list] of [
    [postGeo, posts],
    [railGeo, rails],
  ] as [THREE.BufferGeometry, THREE.Matrix4[]][]) {
    const im = new THREE.InstancedMesh(geo, wood, list.length);
    list.forEach((m, i) => im.setMatrixAt(i, m));
    im.castShadow = im.receiveShadow = true;
    im.computeBoundingSphere();
    g.add(im);
  }
  return g;
}

/** Round hay bales: loose physics bodies a car can knock rolling. */
export class HayBales {
  readonly mesh: THREE.InstancedMesh;
  readonly bodies: RAPIER.RigidBody[] = [];
  private m = new THREE.Matrix4();
  constructor(spots: { x: number; y: number; z: number; rot: number }[], world: RAPIER.World) {
    const R = 0.95,
      W = 1.3;
    const geo = new THREE.CylinderGeometry(R, R, W, 18, 1);
    geo.rotateZ(Math.PI / 2); // lying on its side, rolling axis along x
    const mat = new ToonMaterial();
    // a spiral on the ends, straw lines round the barrel
    const p = positionLocal as N;
    const r = p.y.mul(p.y).add(p.z.mul(p.z)).sqrt();
    const ang = atan(p.z, p.y);
    const spiral = sin(r.mul(9).add(ang)).mul(0.5).add(0.5);
    const isEnd = smoothstep(W / 2 - 0.02, W / 2, abs(p.x));
    const lines = sin(ang.mul(40).add(p.x.mul(3))).mul(0.5).add(0.5);
    const straw = mix(color(0xe9c66a), color(0xc99a45), mix(lines.mul(0.35), spiral.mul(0.6), isEnd));
    mat.colorNode = straw.mul((hash(instanceIndex) as N).mul(0.12).add(0.94)).mul(float(1)) as N;
    this.mesh = new THREE.InstancedMesh(geo, mat, spots.length);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    for (const s of spots) {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.rot);
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(s.x, s.y + R + 0.05, s.z).setRotation(q).setLinearDamping(0.15).setAngularDamping(0.6),
      );
      const rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
      world.createCollider(
        RAPIER.ColliderDesc.cylinder(W / 2, R)
          .setRotation({ x: rot.x, y: rot.y, z: rot.z, w: rot.w })
          .setMass(260)
          .setFriction(0.8)
          .setRestitution(0.15)
          .setCollisionGroups(groups(GROUP.prop, 0xffff)),
        body,
      );
      this.bodies.push(body);
    }
    this.update();
  }
  update() {
    this.bodies.forEach((b, i) => {
      const t = b.translation(),
        r = b.rotation();
      this.m.compose(new THREE.Vector3(t.x, t.y, t.z), new THREE.Quaternion(r.x, r.y, r.z, r.w), new THREE.Vector3(1, 1, 1));
      this.mesh.setMatrixAt(i, this.m);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
