// The car you see: a chunky little two-door with big wheels and short overhangs, modelled in code from a side
// profile pushed out to its width with rounded edges, so from the high camera it reads as a toy.

import * as THREE from 'three/webgpu';
import { ToonMaterial, toon } from '../render/lighting';
import type { Car, CarSpec } from './car';
import { color, mix, positionLocal, smoothstep, abs, uniform } from 'three/tsl';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

export interface Livery {
  paint: number;
  /** stripe and roof roundel */
  trim: number;
  number: number;
}

export const LIVERIES: Livery[] = [
  { paint: 0xe9493c, trim: 0xfff3dc, number: 1 },
  { paint: 0x3f86f2, trim: 0xfff3dc, number: 2 },
  { paint: 0xf4c22c, trim: 0x2b2340, number: 3 },
  { paint: 0x3fbf78, trim: 0xfff3dc, number: 4 },
];

function profile(points: [number, number][], width: number, bevel: number, curve = 6) {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) shape.lineTo(points[i][0], points[i][1]);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width - bevel * 2,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel * 0.9,
    bevelSegments: 3,
    curveSegments: curve,
  });
  geo.translate(0, 0, -(width - bevel * 2) / 2);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/** Several parts as one: each placed by its position, then joined into a single shape (one draw instead of
 * several). With `tints`, each part also carries its own colour. */
function joined(parts: { geo: THREE.BufferGeometry; at?: [number, number, number]; tint?: number }[]) {
  const pos: number[] = [],
    nrm: number[] = [],
    col: number[] = [];
  const c = new THREE.Color();
  for (const part of parts) {
    const g = (part.geo.index ? part.geo.toNonIndexed() : part.geo.clone()) as THREE.BufferGeometry;
    if (part.at) g.translate(...part.at);
    const p = g.getAttribute('position'),
      n = g.getAttribute('normal');
    c.set(part.tint ?? 0xffffff);
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nrm.push(n.getX(i), n.getY(i), n.getZ(i));
      col.push(c.r, c.g, c.b);
    }
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  if (parts.some((p) => p.tint !== undefined)) out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  out.computeBoundingSphere();
  return out;
}

function roundedPoints(pts: [number, number][], r: number, seg = 4): [number, number][] {
  // round every corner of a closed polygon a little
  const out: [number, number][] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n],
      p1 = pts[i],
      p2 = pts[(i + 1) % n];
    const d0 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]),
      d2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const rr = Math.min(r, d0 * 0.45, d2 * 0.45);
    const a: [number, number] = [p1[0] + ((p0[0] - p1[0]) / d0) * rr, p1[1] + ((p0[1] - p1[1]) / d0) * rr];
    const b: [number, number] = [p1[0] + ((p2[0] - p1[0]) / d2) * rr, p1[1] + ((p2[1] - p1[1]) / d2) * rr];
    for (let j = 0; j <= seg; j++) {
      const t = j / seg;
      // quadratic bezier a -> p1 -> b
      const x = (1 - t) * (1 - t) * a[0] + 2 * (1 - t) * t * p1[0] + t * t * b[0];
      const y = (1 - t) * (1 - t) * a[1] + 2 * (1 - t) * t * p1[1] + t * t * b[1];
      out.push([x, y]);
    }
  }
  return out;
}

export class CarView {
  readonly root = new THREE.Group();
  readonly body = new THREE.Group();
  readonly wheels: THREE.Group[] = [];
  readonly spins: THREE.Object3D[] = [];
  private tailGlow = uniform(0.6);

  constructor(private spec: CarSpec, livery: Livery) {
    const paint = toon(livery.paint, { shine: 1 });
    // a two-tone body: the paint, with a pale stripe down the middle of the bonnet and roof seen from above
    const trimC = color(livery.trim);
    const stripe = smoothstep(0.2, 0.17, abs((positionLocal as N).x));
    paint.colorNode = mix(color(livery.paint), trimC, stripe.mul(smoothstep(0.1, 0.3, (positionLocal as N).y))) as N;
    const dark = toon(0x2a2433);
    const glass = toon(0x1d2b4a, { shine: 1.4 });
    const chrome = toon(0xe8e2dc, { shine: 1 });
    const lamp = new ToonMaterial({ color: new THREE.Color(0xfff6d8) });
    lamp.emissiveNode = color(0xfff3cc).mul(1.6) as N;
    const tail = new ToonMaterial({ color: new THREE.Color(0xff2a1c) });
    tail.emissiveNode = color(0xff2a1c).mul(this.tailGlow) as N;

    // parts that share a material are joined into one shape, so a car is ten draws instead of twenty-two; the
    // lamps and the roof bar are too small to cast a shadow worth drawing
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D = this.body, shadow = true) => {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = shadow;
      m.receiveShadow = true;
      parent.add(m);
      return m;
    };

    // lower body
    const lower = roundedPoints(
      [
        [-2.02, -0.4],
        [1.98, -0.4],
        [2.1, -0.12],
        [2.06, 0.12],
        [1.8, 0.3],
        [0.72, 0.4],
        [-1.3, 0.42],
        [-1.98, 0.36],
        [-2.1, 0.06],
      ],
      0.18,
    );
    // cabin glass and roof
    const cab = roundedPoints(
      [
        [0.86, 0.36],
        [0.1, 0.96],
        [-0.98, 0.96],
        [-1.42, 0.38],
      ],
      0.14,
    );
    const roof = roundedPoints(
      [
        [0.18, 0.9],
        [-1.02, 0.9],
        [-1.0, 1.02],
        [0.12, 1.02],
      ],
      0.05,
      2,
    );
    add(joined([{ geo: profile(lower, 1.84, 0.14) }, { geo: profile(roof, 1.6, 0.06) }]), paint);
    add(profile(cab, 1.58, 0.1), glass);
    // bumpers
    const bumper = new THREE.BoxGeometry(1.86, 0.2, 0.22);
    add(joined([{ geo: bumper, at: [0, -0.3, 2.1] }, { geo: bumper, at: [0, -0.3, -2.1] }]), dark);
    // lamps
    const head = new THREE.BoxGeometry(0.34, 0.14, 0.1);
    const tailBox = new THREE.BoxGeometry(0.32, 0.12, 0.08);
    add(joined([-0.6, 0.6].map((sx) => ({ geo: head, at: [sx, 0.05, 2.12] as [number, number, number] }))), lamp, this.body, false);
    add(joined([-0.6, 0.6].map((sx) => ({ geo: tailBox, at: [sx, 0.12, -2.11] as [number, number, number] }))), tail, this.body, false);
    // a little roof light bar for character
    add(new THREE.BoxGeometry(0.9, 0.08, 0.16), chrome, this.body, false).position.set(0, 1.07, -0.25);

    // wheels: a rounded tyre around a pale rim, with a bar across the hub so you can see the wheel turn; one shape
    // with its colours in it
    const tyreGeo = new THREE.LatheGeometry(
      [
        new THREE.Vector2(0.23, -0.17),
        new THREE.Vector2(spec.radius - 0.05, -0.17),
        new THREE.Vector2(spec.radius, -0.12),
        new THREE.Vector2(spec.radius, 0.12),
        new THREE.Vector2(spec.radius - 0.05, 0.17),
        new THREE.Vector2(0.23, 0.17),
      ],
      22,
    );
    tyreGeo.rotateZ(Math.PI / 2);
    const rimGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.3, 14);
    rimGeo.rotateZ(Math.PI / 2);
    const hubGeo = new THREE.BoxGeometry(0.32, 0.1, 0.36);
    const wheelGeo = joined([
      { geo: tyreGeo, tint: 0x2e2838 },
      { geo: rimGeo, tint: 0xe8e2dc },
      { geo: hubGeo, tint: 0x2a2433 },
    ]);
    const wheelMat = new ToonMaterial({ vertexColors: true });
    for (const w of [
      [-spec.wheelX, spec.wheelFront],
      [spec.wheelX, spec.wheelFront],
      [-spec.wheelX, spec.wheelRear],
      [spec.wheelX, spec.wheelRear],
    ]) {
      const g = new THREE.Group();
      g.position.set(w[0], spec.attachY - spec.rest * 0.6, w[1]);
      const spin = new THREE.Group();
      add(wheelGeo, wheelMat, spin);
      g.add(spin);
      this.body.add(g);
      this.wheels.push(g);
      this.spins.push(spin);
    }
    this.root.add(this.body);
  }

  private q0 = new THREE.Quaternion();
  private q1 = new THREE.Quaternion();

  /** Pose the model between the last two physics steps (alpha 0..1). */
  update(car: Car, alpha: number) {
    const a = car.prev,
      b = car.curr;
    this.root.position.set(a.p.x + (b.p.x - a.p.x) * alpha, a.p.y + (b.p.y - a.p.y) * alpha, a.p.z + (b.p.z - a.p.z) * alpha);
    this.q0.set(a.q.x, a.q.y, a.q.z, a.q.w);
    this.q1.set(b.q.x, b.q.y, b.q.z, b.q.w);
    this.root.quaternion.slerpQuaternions(this.q0, this.q1, alpha);
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i],
        g = this.wheels[i];
      g.position.y = this.spec.attachY - w.drop;
      g.rotation.y = w.front ? -car.steer : 0; // a positive steer turns right, which is toward local -x
      this.spins[i].rotation.x = w.spin;
    }
    // brake lights flare when braking
    this.tailGlow.value = car.braking > 0 || car.handbrake ? 3.2 : 0.6;
  }
}
