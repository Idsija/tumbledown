// How the weapons look: crates, rockets, shells, mines, oil, the warning rings where something is about to land, the
// bomb sights of players who are out, the ram plough and the magnet with its chain of sparks. Everything is drawn from
// the weapons' state alone, so a game online draws the same thing from what the host sends.

import * as THREE from 'three/webgpu';
import { color, mix, positionLocal, smoothstep, abs, step, fract, sin, time, texture, float } from 'three/tsl';
import { ToonMaterial, toon } from '../render/lighting';
import { joined } from '../render/geo';
import { detailTex } from '../render/noise';
import { trailFx } from '../world/blasts';
import type { Dust } from '../world/effects';
import type { Terrain } from '../world/terrain';
import type { Racer } from './match';
import { TUNE, type WeaponState } from './weapons';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

const MAX = { rockets: 12, shells: 16, mines: 12, slicks: 8, rings: 24, beads: 48 };

export class WeaponArt {
  readonly group = new THREE.Group();
  private crates: THREE.InstancedMesh;
  private rockets: THREE.InstancedMesh;
  private shells: THREE.InstancedMesh;
  private mineBase: THREE.InstancedMesh;
  private mineLight: THREE.InstancedMesh;
  private slicks: THREE.InstancedMesh;
  private rings: THREE.InstancedMesh;
  private beads: THREE.InstancedMesh;
  private ploughs: THREE.Object3D[] = [];
  private magnets: THREE.Object3D[] = [];
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private p = new THREE.Vector3();
  private s = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);
  private n = new THREE.Vector3();
  private c = new THREE.Color();
  private e = new THREE.Euler();
  private trailT = 0;

  constructor(
    private terrain: Terrain,
    private crateSpots: { x: number; y: number; z: number }[],
    racers: Racer[],
  ) {
    const inst = (geo: THREE.BufferGeometry, mat: THREE.Material, count: number, shadow = true) => {
      const mesh = new THREE.InstancedMesh(geo, mat, count);
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.group.add(mesh);
      return mesh;
    };
    const p = positionLocal as N;

    // crates: warm orange with a darker frame, glowing a little so they read from far off
    const crateMat = new ToonMaterial();
    const ax = step(0.42, abs(p.x)),
      ay = step(0.42, abs(p.y)),
      az = step(0.42, abs(p.z));
    const frame = step(1.5, (ax as N).add(ay).add(az));
    const crateC = mix(color(0xffb03d), color(0xd8441f), frame);
    crateMat.colorNode = crateC as N;
    crateMat.emissiveNode = (crateC as N).mul(0.35);
    this.crates = inst(new THREE.BoxGeometry(1.1, 1.1, 1.1), crateMat, crateSpots.length);

    // a rocket: white body, red nose and fins, along +z
    const body = new THREE.CylinderGeometry(0.16, 0.16, 1.0, 10).rotateX(Math.PI / 2);
    const tip = new THREE.ConeGeometry(0.16, 0.38, 10).rotateX(Math.PI / 2);
    const fin = new THREE.BoxGeometry(0.62, 0.05, 0.26);
    const fin2 = new THREE.BoxGeometry(0.05, 0.62, 0.26);
    const rocketGeo = joined([
      { geo: body, tint: 0xf4efe6 },
      { geo: tip, at: [0, 0, 0.69], tint: 0xe9493c },
      { geo: fin, at: [0, 0, -0.4], tint: 0xe9493c },
      { geo: fin2, at: [0, 0, -0.4], tint: 0xe9493c },
    ]);
    this.rockets = inst(rocketGeo, new ToonMaterial({ vertexColors: true }), MAX.rockets);

    // shells and bombs: dark, with a pale band
    const shellMat = new ToonMaterial({ shine: 0.6 });
    shellMat.colorNode = mix(color(0x2f2a3a), color(0xe9e2d0), smoothstep(0.03, 0.0, abs(p.y.sub(0.05)).sub(0.04))) as N;
    this.shells = inst(new THREE.SphereGeometry(0.36, 12, 8), shellMat, MAX.shells);

    // mines: a flat drum and a blinking red light
    this.mineBase = inst(new THREE.CylinderGeometry(0.46, 0.55, 0.2, 16).translate(0, 0.1, 0), toon(0x4a4a3a), MAX.mines);
    const lightMat = new ToonMaterial({ color: new THREE.Color(0xff2a1c) });
    lightMat.emissiveNode = color(0xff2a1c).mul(step(0.0, sin(time.mul(10))).mul(2.6)) as N;
    this.mineLight = inst(new THREE.SphereGeometry(0.13, 10, 6).translate(0, 0.22, 0), lightMat, MAX.mines, false);

    // oil: a glossy black pool with a rainbow sheen and a ragged edge
    const oilMat = new ToonMaterial({ shine: 1.6, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    const r = p.xz.length();
    const nz = (texture(detailTex, p.xz.mul(0.12)) as N).r;
    const sheen = sin(r.mul(9).add(nz.mul(14)).add(time.mul(0.6))).mul(0.5).add(0.5);
    oilMat.colorNode = mix(color(0x15121d), mix(color(0x3b2a6a), color(0x1f5a5a), sheen), smoothstep(0.4, 0.9, nz).mul(0.55)) as N;
    oilMat.opacityNode = smoothstep(1.0, 0.86, r.add(nz.sub(0.5).mul(0.3))) as N;
    const oilGeo = new THREE.CircleGeometry(1, 32).rotateX(-Math.PI / 2);
    this.slicks = inst(oilGeo, oilMat, MAX.slicks, false);
    this.slicks.renderOrder = 1;

    // warning rings where shells will land, and the bomb sights: bright, unlit, drawn over the grass
    const ringMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    ringMat.colorNode = color(0xffffff).mul(1.3) as N;
    ringMat.opacityNode = float(0.9) as N;
    this.rings = inst(new THREE.RingGeometry(0.84, 1, 48).rotateX(-Math.PI / 2), ringMat, MAX.rings, false);
    this.rings.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX.rings * 3), 3);
    this.rings.renderOrder = 2;

    // the magnet's chain of sparks
    const beadMat = new ToonMaterial({ color: new THREE.Color(0x9fd0ff) });
    beadMat.emissiveNode = color(0x7fc0ff).mul(2.2) as N;
    this.beads = inst(new THREE.SphereGeometry(0.15, 8, 6), beadMat, MAX.beads, false);

    // on each car: a striped ram plough on the nose and a horseshoe magnet on the roof, shown while in use
    const ploughMat = new ToonMaterial();
    const stripes = mix(color(0xf4c22c), color(0x2a2433), step(0.5, fract(p.x.add(p.z).mul(1.6))));
    ploughMat.colorNode = stripes as N;
    ploughMat.emissiveNode = (stripes as N).mul(0.25);
    // a wedge: tall at the bumper, sloping down to a low front edge, so its striped top faces up into the camera
    const wedge = new THREE.Shape([new THREE.Vector2(0, 0.5), new THREE.Vector2(0, -0.12), new THREE.Vector2(0.95, -0.12), new THREE.Vector2(0.95, 0.0)]);
    const ploughGeo = new THREE.ExtrudeGeometry(wedge, { depth: 2.1, bevelEnabled: false }).rotateY(-Math.PI / 2).translate(1.05, 0, 0);
    ploughGeo.computeVertexNormals();
    const arc = new THREE.TorusGeometry(0.3, 0.1, 8, 18, Math.PI);
    const leg = new THREE.CylinderGeometry(0.1, 0.1, 0.16, 8);
    const magnetGeo = joined([
      { geo: arc, tint: 0xe9493c },
      { geo: leg, at: [-0.3, -0.06, 0], tint: 0xe8e2dc },
      { geo: leg, at: [0.3, -0.06, 0], tint: 0xe8e2dc },
    ]).rotateY(Math.PI / 2);
    const magnetMat = new ToonMaterial({ vertexColors: true, shine: 0.8 });
    for (const rc of racers) {
      const pl = new THREE.Mesh(ploughGeo, ploughMat);
      pl.position.set(0, -0.05, 1.9);
      pl.castShadow = true;
      pl.visible = false;
      rc.view.root.add(pl);
      this.ploughs.push(pl);
      const mg = new THREE.Mesh(magnetGeo, magnetMat);
      mg.position.set(0, 1.3, -0.2);
      mg.castShadow = true;
      mg.visible = false;
      rc.view.root.add(mg);
      this.magnets.push(mg);
    }
  }

  /** a rotation that lays a flat thing on the slope of the land at (x, z) */
  private ground(x: number, z: number) {
    const t = this.terrain,
      e = 1;
    this.n.set(t.heightAt(x - e, z) - t.heightAt(x + e, z), 2 * e, t.heightAt(x, z - e) - t.heightAt(x, z + e)).normalize();
    return this.q.setFromUnitVectors(this.up, this.n);
  }

  /** Draw the weapons as they are now. `focus` is the middle of the picture (bomb sights hang off it). */
  draw(st: WeaponState, racers: Racer[], focus: { x: number; z: number } | null, dt: number, dust: Dust | null) {
    const now = performance.now() / 1000;
    // crates spin and bob; a taken crate is gone until it comes back
    for (let k = 0; k < this.crateSpots.length; k++) {
      const c = this.crateSpots[k];
      const back = st.gone[k] <= 0;
      const a = now * 1.4 + k * 1.7;
      this.q.setFromEuler(this.e.set(0.35, a, 0.2));
      const s = back ? 1 : 0;
      this.m.compose(this.p.set(c.x, c.y + Math.sin(now * 2.2 + k) * 0.18, c.z), this.q, this.s.set(s, s, s));
      this.crates.setMatrixAt(k, this.m);
    }
    this.crates.count = this.crateSpots.length;
    this.crates.instanceMatrix.needsUpdate = true;

    this.trailT -= dt;
    const puff = this.trailT <= 0 && dust;
    if (puff) this.trailT = 1 / 45;

    let n = 0;
    for (const k of st.rockets) {
      this.q.setFromAxisAngle(this.up, Math.atan2(k.vx, k.vz));
      this.m.compose(this.p.set(k.x, k.y, k.z), this.q, this.s.set(1, 1, 1));
      this.rockets.setMatrixAt(n++, this.m);
      if (puff) {
        const sp = Math.hypot(k.vx, k.vz) || 1;
        trailFx(dust, k.x - (k.vx / sp) * 0.8, k.y, k.z - (k.vz / sp) * 0.8, true);
      }
    }
    this.rockets.count = n;
    this.rockets.instanceMatrix.needsUpdate = true;

    n = 0;
    let rn = 0;
    for (const sh of st.shells) {
      const u = Math.min(1, sh.age / sh.T);
      const x = sh.x0 + (sh.x1 - sh.x0) * u,
        z = sh.z0 + (sh.z1 - sh.z0) * u;
      const y = sh.y0 + (sh.y1 - sh.y0) * u + 4 * sh.h * u * (1 - u);
      this.q.identity();
      const tall = sh.kind === 'strike' ? 1.5 : 1;
      this.m.compose(this.p.set(x, y, z), this.q, this.s.set(1, tall, 1));
      this.shells.setMatrixAt(n++, this.m);
      if (puff) trailFx(dust, x, y + 0.3, z, false);
      // the warning ring tightens as it comes down
      if (rn < MAX.rings) {
        const rr = sh.r * (1.3 - 0.3 * u);
        this.ground(sh.x1, sh.z1);
        this.m.compose(this.p.set(sh.x1, this.terrain.heightAt(sh.x1, sh.z1) + 0.3, sh.z1), this.q, this.s.set(rr, 1, rr));
        this.rings.setMatrixAt(rn, this.m);
        this.rings.setColorAt(rn, this.c.set(u > 0.7 && Math.sin(now * 40) > 0 ? 0xfff0b0 : 0xff4a2a));
        rn++;
      }
    }
    this.shells.count = n;
    this.shells.instanceMatrix.needsUpdate = true;

    // bomb sights of the players who are out: a ring in their colour with a dot in the middle
    if (focus)
      for (const r of racers) {
        const a = st.arms[r.id];
        if (!a.aimOn || rn > MAX.rings - 2) continue;
        const x = focus.x + a.aimX,
          z = focus.z + a.aimZ;
        const y = this.terrain.heightAt(x, z) + 0.35;
        const ready = a.cool <= 0;
        const rr = TUNE.strikeBlast * (ready ? 1 + Math.sin(now * 6) * 0.05 : 0.55 + 0.45 * (1 - a.cool / TUNE.strikeCool));
        this.ground(x, z);
        this.m.compose(this.p.set(x, y, z), this.q, this.s.set(rr, 1, rr));
        this.rings.setMatrixAt(rn, this.m);
        this.rings.setColorAt(rn++, this.c.set(r.colour));
        this.m.compose(this.p.set(x, y, z), this.q, this.s.set(0.8, 1, 0.8));
        this.rings.setMatrixAt(rn, this.m);
        this.rings.setColorAt(rn++, this.c.set(r.colour));
      }
    this.rings.count = rn;
    this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;

    n = 0;
    for (const mn of st.mines) {
      this.ground(mn.x, mn.z);
      // dropped mines pop in
      const s = Math.min(1, 0.3 + mn.age * 4);
      this.m.compose(this.p.set(mn.x, mn.y, mn.z), this.q, this.s.set(s, s, s));
      this.mineBase.setMatrixAt(n, this.m);
      this.mineLight.setMatrixAt(n, this.m);
      n++;
    }
    this.mineBase.count = this.mineLight.count = n;
    this.mineBase.instanceMatrix.needsUpdate = this.mineLight.instanceMatrix.needsUpdate = true;

    n = 0;
    for (const sl of st.slicks) {
      const R = TUNE.slickR * Math.min(1, (TUNE.slickLife - sl.age) / 2) * Math.min(1, 0.4 + sl.age * 3);
      if (R <= 0.05) continue;
      this.ground(sl.x, sl.z);
      this.m.compose(this.p.set(sl.x, this.terrain.heightAt(sl.x, sl.z) + 0.05, sl.z), this.q, this.s.set(R, 1, R));
      this.slicks.setMatrixAt(n++, this.m);
    }
    this.slicks.count = n;
    this.slicks.instanceMatrix.needsUpdate = true;

    // the magnet: a sagging, buzzing chain of sparks from one roof to the other
    n = 0;
    const holding = new Set<number>();
    for (const b of st.beams) {
      holding.add(b.from);
      const a = racers[b.from].view.root.position,
        c = racers[b.to].view.root.position;
      const count = 12;
      for (let k = 0; k < count && n < MAX.beads; k++) {
        const u = (k + 0.5) / count;
        const wob = Math.sin(now * 30 + k * 1.3) * 0.18;
        this.p.set(a.x + (c.x - a.x) * u + wob, a.y + 1.3 + (c.y - a.y) * u - Math.sin(u * Math.PI) * 0.6 + Math.cos(now * 27 + k) * 0.15, a.z + (c.z - a.z) * u - wob);
        this.q.identity();
        const s = 0.8 + Math.sin(now * 40 + k * 2) * 0.3;
        this.m.compose(this.p, this.q, this.s.set(s, s, s));
        this.beads.setMatrixAt(n++, this.m);
      }
    }
    this.beads.count = n;
    this.beads.instanceMatrix.needsUpdate = true;
    for (const r of racers) {
      this.ploughs[r.id].visible = st.arms[r.id].ramT > 0 && r.alive;
      this.magnets[r.id].visible = holding.has(r.id) && r.alive;
    }
  }
}
