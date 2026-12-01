// Small helpers for building shapes in code.

import * as THREE from 'three/webgpu';

/** Several parts as one: each placed by its position, then joined into a single shape (one draw instead of
 * several). With `tints`, each part also carries its own colour. */
export function joined(parts: { geo: THREE.BufferGeometry; at?: [number, number, number]; tint?: number }[]) {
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

