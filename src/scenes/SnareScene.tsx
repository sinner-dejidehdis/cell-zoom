// The fusion site under a docked insulin granule (1 unit = 1 angstrom). y is the plasma membrane's normal into
// the cell, y = 0 its cytosolic surface; the granule membrane is above. The half z > 0 is cut away, like the granule.
// Structures (all rat, tools/pdb/build_snare.py): 3C98 Munc18-1 with closed syntaxin-1A; 7UDB Munc18-1 holding
// syntaxin-1A and VAMP2 (template); 1SFC the SNARE four-helix bundle; 5W5C the bundle with complexin-1 and two
// synaptotagmin-1 C2B domains; 3HD7 the cis complex with its transmembrane helices. Each is a measured structure;
// how it sits against the membranes, the membrane gaps, linkers and transmembrane segments drawn by hand, the
// unbound VAMP2 and SNAP-25, and the motion between steps are illustrations (interpolated, not real paths or times).
import { Html } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { granuleDiameter } from '../engine/anchors';
import { lookAt } from '../engine/Controller';
import { getData, type SnareAtom, type SnareChain, type SnareData } from '../engine/data';
import { CONTACT_RADIUS_NM } from '../engine/granule';
import { stepOf, useSim } from '../engine/store';
import { getWorld } from '../engine/world';
import type { SceneProps } from './types';

const LEVEL = 'snare-complex';
const COLOR = {
  vamp2: '#e8505b',
  stx: '#f2c14e',
  sn1: '#43b86f',
  sn2: '#2f9158',
  cpx: '#a77de0',
  munc18: '#b9c6d8',
  syt: '#ff9a3c',
  sytp: '#ff7a1a',
  ca: '#7fe3ff',
  pm: '#8fb6cc',
  gm: '#c9b8e8',
};
const ELEMENT: Record<string, string> = { N: '#4a6cff', O: '#ff3b3b', S: '#ffe14d' };
const RC = CONTACT_RADIUS_NM * 10; // the membranes drawn here reach this far from the contact point (A)
const HALF_GAP = 60; // gap at the bundle after the N-terminal half has zipped (illustrative)
const FUSE_GAP = 10; // gap just before the membranes merge (illustrative)
const PORE = 40; // final pore lumen radius (illustrative)
const LABEL_SLOTS = 7;
const ORIGIN = new THREE.Vector3();

type Res = Map<number, THREE.Vector3>;

function toMap(c: SnareChain | undefined): Res {
  const m: Res = new Map();
  if (!c) return m;
  c.resi.forEach((r, k) => m.set(r, new THREE.Vector3(c.ca[k * 3], c.ca[k * 3 + 1], c.ca[k * 3 + 2])));
  return m;
}

function lerpMaps(a: Res, b: Res, k: number): Res {
  const out: Res = new Map();
  for (const [r, p] of a) {
    const q = b.get(r);
    if (q) out.set(r, p.clone().lerp(q, k));
  }
  return out;
}

const ease = (x: number) => THREE.MathUtils.smoothstep(x, 0, 1);
const ramp = (t: number, a: number, b: number) => THREE.MathUtils.smoothstep(t, a, b);

function bezier(p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, s: number): THREE.Vector3 {
  const u = 1 - s;
  return p0.clone().multiplyScalar(u * u).addScaledVector(p1, 2 * u * s).addScaledVector(p2, s * s);
}

/** Residues lo..hi laid along a curve from `from` (lo) to `to` (hi), with a gentle wave (an unstructured chain). */
function looseChain(lo: number, hi: number, from: THREE.Vector3, ctrl: THREE.Vector3, to: THREE.Vector3, wave: number, seed = 0): Res {
  const m: Res = new Map();
  const n = Math.max(1, hi - lo);
  for (let r = lo; r <= hi; r++) {
    const s = (r - lo) / n;
    const p = bezier(from, ctrl, to, s);
    p.x += wave * Math.sin(s * 9 + seed);
    p.z += wave * Math.cos(s * 7 + seed * 1.7);
    m.set(r, p);
  }
  return m;
}

/** Tube through a chain's C-alpha atoms (smoothed over about one helical turn), split where residues are missing. */
function tubeGeometry(res: Res, radius: number): THREE.BufferGeometry | null {
  const keys = [...res.keys()].sort((a, b) => a - b);
  const segs: THREE.Vector3[][] = [];
  let cur: THREE.Vector3[] = [];
  keys.forEach((r, i) => {
    const p = res.get(r)!;
    if (i > 0 && r - keys[i - 1] > 1 && p.distanceTo(res.get(keys[i - 1])!) > 4.6) {
      segs.push(cur);
      cur = [];
    }
    cur.push(p);
  });
  segs.push(cur);
  const parts: THREE.BufferGeometry[] = [];
  for (const s of segs) {
    if (s.length < 2) continue;
    // Moving averages over about two and then one helical turn: a helix becomes its axis (the leftover
    // wobble is under 0.1 A on average), a loop stays a loop.
    const avg = (q: THREE.Vector3[], h: number) => q.length < 5 ? q : q.map((_, i) => {
      if (i === 0 || i === q.length - 1) return q[i];
      const a = Math.max(0, i - h), b = Math.min(q.length - 1, i + h);
      const v = new THREE.Vector3();
      for (let k = a; k <= b; k++) v.add(q[k]);
      return v.divideScalar(b - a + 1);
    });
    const pts = avg(avg(s, 3), 2);
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    parts.push(new THREE.TubeGeometry(curve, Math.max(4, pts.length * 3), radius, 10, false));
  }
  if (!parts.length) return null;
  const g = parts.length === 1 ? parts[0] : mergeGeometries(parts);
  if (parts.length > 1) parts.forEach((p) => p.dispose());
  return g;
}

/** A tube mesh whose shape is rebuilt when its residues move. */
class Chain {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.MeshStandardMaterial;
  constructor(color: string, readonly radius: number) {
    this.material = new THREE.MeshStandardMaterial({ color, roughness: 0.6, transparent: true });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.raycast = () => null;
    this.mesh.frustumCulled = false;
  }
  set(res: Res | null, opacity = 1, radius = this.radius) {
    this.mesh.geometry.dispose();
    const g = res && opacity > 0.01 ? tubeGeometry(res, radius) : null;
    this.mesh.geometry = g ?? new THREE.BufferGeometry();
    this.material.opacity = opacity;
    this.material.depthWrite = opacity > 0.6;
  }
}

// ---- Membranes: surfaces of revolution about the y axis (the line through the contact point) ----

interface MembraneShape {
  /** Gap between the membranes at the contact point (A). */
  gap: number;
  /** Pore lumen radius (A); < 0: not fused. */
  pore: number;
}

function membraneGeometry(S: SnareData, granuleRadius: number, shape: MembraneShape): THREE.BufferGeometry {
  const T = S.membrane;
  const Gd = S.gap.docked;
  const Rg = granuleRadius;
  const sag = (r: number) => Rg - Math.sqrt(Math.max(0, Rg * Rg - r * r));
  // Lower (cytosolic) surface of the granule membrane: the docked sphere, pulled down near the contact.
  const low = (r: number) => Math.max(Gd + sag(r) + (shape.gap - Gd) * (1 - THREE.MathUtils.smoothstep(r, 40, 260)), shape.gap);
  // Where y = f(r) meets the sphere of radius RC around the contact (the granule level draws beyond it).
  const reach = (f: (r: number) => number) => {
    let a = 0, b = RC;
    for (let k = 0; k < 40; k++) {
      const m = (a + b) / 2;
      if (Math.hypot(m, f(m)) < RC) a = m;
      else b = m;
    }
    return a;
  };
  // Each membrane is a mid-plane curve in (r, y) with the normal towards its cytosolic side.
  type Pt = { p: THREE.Vector2; n: THREE.Vector2 };
  const N = 40;
  const curve = (f: (r: number) => number, r0: number, r1: number, up: number): Pt[] =>
    Array.from({ length: N + 1 }, (_, k) => {
      const r = r0 + ((r1 - r0) * k) / N;
      const d = (f(r + 0.5) - f(r - 0.5));
      return { p: new THREE.Vector2(r, f(r)), n: new THREE.Vector2(-d, 1).normalize().multiplyScalar(up) };
    });
  const pmMid = () => -T / 2;
  const gmMid = (r: number) => low(r) + T / 2;
  const mids: Pt[][] = [];
  if (shape.pore < 0) {
    mids.push(curve(pmMid, 0, reach(pmMid), 1));
    mids.push(curve(gmMid, 0, reach(gmMid), -1));
  } else {
    // One fused membrane: the plasma membrane turns up around the pore into the granule membrane.
    const rho = (shape.gap + T) / 2;
    const cx = shape.pore + T / 2 + rho, cy = (-T / 2 + shape.gap + T / 2) / 2;
    const arc: Pt[] = Array.from({ length: 33 }, (_, k) => {
      const a = (3 * Math.PI) / 2 - (Math.PI * k) / 32;
      const p = new THREE.Vector2(cx + rho * Math.cos(a), cy + rho * Math.sin(a));
      return { p, n: new THREE.Vector2(cx, cy).sub(p).normalize() };
    });
    mids.push([...curve(pmMid, reach(pmMid), cx, 1), ...arc.slice(1, -1), ...curve(gmMid, cx, reach(gmMid), -1)]);
  }
  const off = (m: Pt[], k: number) => m.map((q) => q.p.clone().addScaledVector(q.n, k * T));
  const pm = new THREE.Color(COLOR.pm), gm = new THREE.Color(COLOR.gm), white = new THREE.Color('#ffffff');
  const tint = (y: number, light: number) => pm.clone().lerp(gm, THREE.MathUtils.smoothstep(y, shape.gap * 0.3, shape.gap * 0.7 + 1)).lerp(white, light);
  const pos: number[] = [];
  const col: number[] = [];
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, ca: THREE.Color, cb: THREE.Color, cc: THREE.Color) => {
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    col.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b);
  };
  const SEG = 48;
  for (const m of mids) {
    // Surfaces: both faces of the bilayer, turned about the y axis over the kept half (z <= 0).
    for (const k of [0.5, -0.5]) {
      const line = off(m, k);
      for (let i = 0; i < line.length - 1; i++) {
        for (let j = 0; j < SEG; j++) {
          const a0 = Math.PI / 2 + (Math.PI * j) / SEG, a1 = Math.PI / 2 + (Math.PI * (j + 1)) / SEG;
          const v = (q: THREE.Vector2, a: number) => new THREE.Vector3(q.x * Math.sin(a), q.y, q.x * Math.cos(a));
          const p00 = v(line[i], a0), p01 = v(line[i], a1), p10 = v(line[i + 1], a0), p11 = v(line[i + 1], a1);
          const c0 = tint(line[i].y, 0), c1 = tint(line[i + 1].y, 0);
          tri(p00, p10, p11, c0, c1, c1);
          tri(p00, p11, p01, c0, c1, c0);
        }
      }
    }
    // The cut face (z = 0), mirrored to both sides: head-group bands light, the tails between them darker.
    const rows: [number, number, number][] = [[-0.5, -0.32, 0.55], [-0.32, 0.32, 0.12], [0.32, 0.5, 0.55]];
    for (const [k0, k1, light] of rows) {
      const A = off(m, k0), B = off(m, k1);
      for (const side of [1, -1]) {
        for (let i = 0; i < A.length - 1; i++) {
          const v = (q: THREE.Vector2) => new THREE.Vector3(side * q.x, q.y, 0.05);
          const c0 = tint(A[i].y, light), c1 = tint(A[i + 1].y, light);
          tri(v(A[i]), v(A[i + 1]), v(B[i + 1]), c0, c1, c1);
          tri(v(A[i]), v(B[i + 1]), v(B[i]), c0, c1, c0);
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

// ---- Poses ----

interface Prepared {
  closedStx: Res;
  templ: { stx: Res; vamp2: Res };
  /** Syntaxin's N-terminal part (N-peptide and Habc domain) in the template; 1SFC has only the SNARE motif. */
  templN: Res;
  bundle: { vamp2: Res; stx: Res; sn1: Res; sn2: Res };
  cpx: Res;
  cis: { vamp2: Res; stx: Res; sn1: Res; sn2: Res };
  /** Layer coordinate of each bundle VAMP2 residue (from the layer heights along the bundle). */
  vampLayer: Map<number, number>;
  freeSn1: Res;
  freeSn2: Res;
  munc18Closed: THREE.Matrix4;
  zeroCentre: THREE.Vector3;
  c2b: THREE.Vector3;
  c2bp: THREE.Vector3;
  caSites: THREE.Vector3[];
}

function prepare(S: SnareData): Prepared {
  const st = S.states;
  const bundle = { vamp2: toMap(st.bundle.chains.vamp2), stx: toMap(st.bundle.chains.stx), sn1: toMap(st.bundle.chains.sn1), sn2: toMap(st.bundle.chains.sn2) };
  const x0 = S.layers.find((l) => l.n === 0)!.x;
  const x8 = S.layers.find((l) => l.n === 8)!.x;
  const slope = (x8 - x0) / 8;
  const vampLayer = new Map<number, number>();
  for (const [r, p] of bundle.vamp2) vampLayer.set(r, (p.x - x0) / slope);
  // Unbound SNAP-25: loose on the plasma membrane, out beyond Munc18, held by its palmitoylated middle (illustrative).
  const anchor = new THREE.Vector3(112, 3, -72);
  const freeSn1 = looseChain(7, 83, new THREE.Vector3(150, 6, -28), new THREE.Vector3(150, 8, -60), anchor, 3, 1);
  const freeSn2 = looseChain(131, 204, anchor, new THREE.Vector3(150, 8, -95), new THREE.Vector3(185, 6, -70), 3, 4);
  const centroid = (atoms: SnareAtom[], role: string) => {
    const v = new THREE.Vector3();
    let n = 0;
    for (const a of atoms) if (a.role === role && a.name.startsWith('OD')) { v.add(new THREE.Vector3(...a.xyz)); n++; }
    return v.divideScalar(Math.max(1, n));
  };
  const caSites = ['syt1', 'syt1p'].flatMap((role) => {
    const c = centroid(S.sytCaAsp.atoms, role);
    return [c.clone().add(new THREE.Vector3(1.9, 0, 0)), c.clone().add(new THREE.Vector3(-1.9, 0, 0))];
  });
  const mid = (m: Res) => { const v = new THREE.Vector3(); m.forEach((p) => v.add(p)); return v.divideScalar(Math.max(1, m.size)); };
  return {
    closedStx: toMap(st.closed.chains.stx),
    templ: { stx: toMap(st.template.chains.stx), vamp2: toMap(st.template.chains.vamp2) },
    templN: new Map([...toMap(st.template.chains.stx)].filter(([r]) => r < 188)),
    bundle,
    cpx: toMap(st.primed.chains.cpx),
    cis: { vamp2: toMap(st.cis.chains.vamp2), stx: toMap(st.cis.chains.stx), sn1: toMap(st.cis.chains.sn1), sn2: toMap(st.cis.chains.sn2) },
    vampLayer,
    freeSn1,
    freeSn2,
    munc18Closed: new THREE.Matrix4().fromArray(S.munc18Closed),
    zeroCentre: mid(new Map(S.zeroLayer.atoms.map((a, i) => [i, new THREE.Vector3(...a.xyz)]))),
    c2b: mid(toMap(st.primed.chains.syt1)),
    c2bp: mid(toMap(st.primed.chains.syt1p)),
    caSites,
  };
}

/** What is on show at time t (s) into step `step`. */
interface Pose {
  gap: number;
  pore: number;
  munc18: { opacity: number; closed: number };
  stx: Res | null;
  stxOpacity: number;
  vamp2: Res | null;
  vampLoose: boolean;
  sn1: Res | null;
  sn2: Res | null;
  snOpacity: number;
  snLoose: boolean;
  front: number;
  cpx: number;
  syt: number;
  ca: number;
  contacts: number;
  cis: number;
  insulin: number;
}

/** Bottom of the granule membrane at horizontal distance r from the contact (A), for a given gap. */
function granuleLow(S: SnareData, Rg: number, gap: number, r: number): number {
  const sag = Rg - Math.sqrt(Math.max(0, Rg * Rg - r * r));
  return S.gap.docked + sag + (gap - S.gap.docked) * (1 - THREE.MathUtils.smoothstep(r, 40, 260));
}

function pose(S: SnareData, P: Prepared, Rg: number, step: number, t: number): Pose {
  const Gd = S.gap.docked, Gz = S.gap.zipped;
  const low = (x: number, z: number, gap: number) => granuleLow(S, Rg, gap, Math.hypot(x, z));
  // Syntaxin's linker and transmembrane helix (drawn by hand) from its last residue into the plasma membrane.
  const withStxTm = (m: Res): Res => {
    const keys = [...m.keys()];
    const last = Math.max(...keys);
    const end = m.get(last)!;
    const top = new THREE.Vector3(end.x - 3, 0, end.z);
    const out = new Map(m);
    const link = looseChain(last, 265, end, end.clone().lerp(top, 0.5).add(new THREE.Vector3(0, 4, 0)), top, 0);
    link.forEach((p, r) => r > last && out.set(r, p));
    for (let r = 266; r <= 288; r++) out.set(r, new THREE.Vector3(top.x, -((r - 265) / 23) * S.membrane, top.z));
    return out;
  };
  // VAMP2: zipped residues on the bundle, the rest from the zip front to its transmembrane helix in the granule membrane.
  const zipped = (front: number, gap: number): Res => {
    const out: Res = new Map();
    let last: THREE.Vector3 | null = null;
    let lastR = 0;
    const loose: number[] = [];
    for (const [r, p] of [...P.bundle.vamp2].sort((a, b) => a[0] - b[0])) {
      if ((P.vampLayer.get(r) ?? 99) <= front) { out.set(r, p); last = p; lastR = r; }
      else loose.push(r);
    }
    const tip = P.bundle.vamp2.get(93)!;
    const tm = new THREE.Vector3(tip.x - 4, 0, tip.z - 4);
    tm.y = low(tm.x, tm.z, gap);
    const from = last ?? P.bundle.vamp2.get(Math.min(...P.bundle.vamp2.keys()))!;
    const ctrl = from.clone().lerp(tm, 0.5).add(new THREE.Vector3(6, Math.max(6, (tm.y - from.y) * 0.4), 0));
    const chain = looseChain(lastR, 94, from, ctrl, tm, front > 8.5 ? 0 : 1.5);
    chain.forEach((p, r) => r > lastR && out.set(r, p));
    for (let r = 95; r <= 116; r++) out.set(r, new THREE.Vector3(tm.x, tm.y + ((r - 94) / 22) * S.membrane, tm.z));
    return out;
  };
  // VAMP2 before it binds: hanging from the granule membrane, unstructured (illustrative).
  const looseVamp = (gap: number): Res => {
    const tm = new THREE.Vector3(58, 0, -58);
    tm.y = low(tm.x, tm.z, gap);
    const out = looseChain(25, 94, new THREE.Vector3(105, tm.y - 30, -30), new THREE.Vector3(95, tm.y - 5, -60), tm, 4, 2);
    for (let r = 95; r <= 116; r++) out.set(r, new THREE.Vector3(tm.x, tm.y + ((r - 94) / 22) * S.membrane, tm.z));
    return out;
  };
  const templVamp = (gap: number): Res => {
    const out = new Map(P.templ.vamp2);
    const end = out.get(80)!;
    const tm = new THREE.Vector3(end.x + 4, 0, end.z - 4);
    tm.y = low(tm.x, tm.z, gap);
    looseChain(80, 94, end, end.clone().lerp(tm, 0.5).add(new THREE.Vector3(5, 0, 0)), tm, 1).forEach((p, r) => r > 80 && out.set(r, p));
    for (let r = 95; r <= 116; r++) out.set(r, new THREE.Vector3(tm.x, tm.y + ((r - 94) / 22) * S.membrane, tm.z));
    return out;
  };
  const base: Pose = {
    gap: Gd, pore: -1, munc18: { opacity: 0, closed: 0 }, stx: null, stxOpacity: 1, vamp2: null, vampLoose: false,
    sn1: null, sn2: null, snOpacity: 1, snLoose: false, front: -99, cpx: 0, syt: 0, ca: 0, contacts: 0, cis: 0, insulin: 0,
  };
  if (step === 0) {
    return { ...base, munc18: { opacity: 1, closed: 1 }, stx: withStxTm(P.closedStx), vamp2: looseVamp(Gd), vampLoose: true, sn1: P.freeSn1, sn2: P.freeSn2, snLoose: true };
  }
  if (step === 1) {
    const k = ease(ramp(t, 0.4, 2.6));
    const kv = ease(ramp(t, 1.4, 3.4));
    return {
      ...base,
      munc18: { opacity: 1, closed: 1 - k },
      stx: withStxTm(lerpMaps(P.closedStx, P.templ.stx, k)),
      vamp2: lerpMaps(looseVamp(Gd), templVamp(Gd), kv),
      vampLoose: kv < 0.5,
      sn1: P.freeSn1, sn2: P.freeSn2, snLoose: true,
    };
  }
  if (step === 2) {
    const k = ease(ramp(t, 0.3, 2.0)); // template -> bundle start
    const front = THREE.MathUtils.lerp(-4, 2, ramp(t, 2.0, 6.5));
    const gap = THREE.MathUtils.lerp(Gd, HALF_GAP, ramp(t, 3.5, 6.5));
    const start = zipped(-4, Gd);
    return {
      ...base,
      gap,
      munc18: { opacity: 1 - ramp(t, 0.6, 2.2), closed: 0 },
      stx: withStxTm(lerpMaps(P.templ.stx, P.bundle.stx, k)),
      vamp2: t < 2 ? lerpMaps(templVamp(Gd), start, k) : zipped(front, gap),
      sn1: lerpMaps(P.freeSn1, P.bundle.sn1, k), sn2: lerpMaps(P.freeSn2, P.bundle.sn2, k), snLoose: k < 0.5,
      front,
      contacts: front >= 0 ? 1 : 0,
    };
  }
  if (step === 3) {
    const front = THREE.MathUtils.lerp(2, 9, ramp(t, 3.2, 6.5));
    const gap = THREE.MathUtils.lerp(HALF_GAP, Gz, ramp(t, 3.2, 6.5));
    return {
      ...base,
      gap,
      stx: withStxTm(P.bundle.stx),
      vamp2: zipped(front, gap),
      sn1: P.bundle.sn1, sn2: P.bundle.sn2,
      front,
      cpx: ramp(t, 0.2, 1.4),
      syt: ramp(t, 0.6, 1.8),
      ca: ramp(t, 2.0, 2.8),
      contacts: 1,
    };
  }
  // step 4: the membranes meet and fuse; the complex ends up cis (3HD7) in the one membrane.
  const gap = THREE.MathUtils.lerp(Gz, FUSE_GAP, ramp(t, 0.2, 2.0));
  const pore = t < 2.2 ? -1 : PORE * ramp(t, 2.2, 5.0);
  const trans = 1 - ramp(t, 2.2, 3.6);
  return {
    ...base,
    gap,
    pore,
    stx: withStxTm(P.bundle.stx),
    stxOpacity: trans,
    vamp2: zipped(9, gap),
    sn1: P.bundle.sn1, sn2: P.bundle.sn2, snOpacity: trans,
    front: 9,
    cpx: trans, syt: trans, ca: trans,
    contacts: 0,
    cis: ramp(t, 3.0, 4.6),
    insulin: t > 4 ? 1 : 0,
  };
}

// ---- Labels for each step ----

function labels(step: number, P: Prepared, S: SnareData, Rg: number): { p: THREE.Vector3; text: string; strong?: boolean }[] {
  const gm = new THREE.Vector3(-150, granuleLow(S, Rg, S.gap.docked, 150) + 25, 0);
  const pm = new THREE.Vector3(-150, -25, 0);
  const common = [
    { p: gm, text: '颗粒膜' },
    { p: pm, text: '质膜（下方是细胞外）' },
  ];
  const at = (m: Res, r: number, dy = 0) => (m.get(r) ?? ORIGIN).clone().add(new THREE.Vector3(0, dy, 0));
  if (step === 0) {
    return [
      ...common,
      { p: new THREE.Vector3(30, 70, -40), text: 'Munc18-1（3C98）' },
      { p: at(P.closedStx, 200, -6), text: '闭合的 syntaxin-1A', strong: true },
      { p: new THREE.Vector3(100, 60, -40), text: 'VAMP2（未结合，形状示意）' },
      { p: new THREE.Vector3(150, 14, -50), text: 'SNAP-25（未结合，形状示意）' },
    ];
  }
  if (step === 1) {
    return [
      ...common,
      { p: new THREE.Vector3(10, 72, -40), text: 'Munc18-1（7UDB）' },
      { p: at(P.templ.stx, 230, -8), text: 'syntaxin 打开', strong: true },
      { p: at(P.templ.vamp2, 60, 6), text: 'VAMP2 被抓上 Munc18', strong: true },
      { p: new THREE.Vector3(150, 14, -50), text: 'SNAP-25' },
    ];
  }
  if (step === 2) {
    return [
      ...common,
      { p: P.zeroCentre.clone().add(new THREE.Vector3(0, -14, 0)), text: '零层：R56 · Q226 · Q53 · Q174（N–O 2.3–2.5 Å）', strong: true },
      { p: at(P.bundle.stx, 205, -8), text: '−7 层：从这一端开始合拢' },
      { p: at(P.bundle.vamp2, 75, 18), text: 'VAMP2 未合拢的一段' },
      { p: at(P.bundle.sn1, 30, -10), text: 'SNAP-25 两条螺旋' },
    ];
  }
  if (step === 3) {
    return [
      ...common,
      { p: P.c2bp.clone().add(new THREE.Vector3(0, 22, -10)), text: 'Syt1 C2B（主界面：R399–SNAP-25 E52 等）', strong: true },
      { p: P.c2b.clone().add(new THREE.Vector3(0, 24, 6)), text: 'Syt1 C2B（与复合素、SNARE 三方界面）' },
      { p: at(P.cpx, 62, 8), text: '复合素中央螺旋' },
      { p: P.caSites[2].clone().add(new THREE.Vector3(0, 8, 0)), text: 'Ca²⁺（位置示意）' },
    ];
  }
  return [
    { p: new THREE.Vector3(-150, -25, 0), text: '合并后的膜' },
    { p: new THREE.Vector3(0, -70, 0), text: '融合孔（形状示意）', strong: true },
    { p: new THREE.Vector3(140, 125, -45), text: '顺式复合体，跨膜段在同一层膜里（3HD7）', strong: true },
    { p: new THREE.Vector3(-60, -120, -20), text: '胰岛素六聚体出到细胞外（示意）' },
  ];
}

export function SnareScene({ role }: SceneProps) {
  const data = getData();
  const S = data.snare;
  const P = useMemo(() => prepare(S), [S]);
  const sim = useSim();
  const current = role === 'current';
  const step = current ? (sim.steps[LEVEL]?.i ?? 0) : 3;
  const granuleIndex = getWorld().entries.granule?.index;
  const Rg = (granuleDiameter(granuleIndex) * 1e4) / 2;

  const chains = useMemo(() => ({
    stx: new Chain(COLOR.stx, 2.3),
    stxN: new Chain(COLOR.stx, 2.3),
    vamp2: new Chain(COLOR.vamp2, 2.3),
    sn1: new Chain(COLOR.sn1, 2.3),
    sn2: new Chain(COLOR.sn2, 2.3),
    cpx: new Chain(COLOR.cpx, 2.0),
    cis: [new Chain(COLOR.vamp2, 2.3), new Chain(COLOR.stx, 2.3), new Chain(COLOR.sn1, 2.3), new Chain(COLOR.sn2, 2.3)],
  }), []);
  const mats = useMemo(() => ({
    membrane: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65, side: THREE.DoubleSide }),
    munc18: new THREE.MeshStandardMaterial({ color: COLOR.munc18, roughness: 0.5, transparent: true, opacity: 0.42, depthWrite: false }),
    syt: new THREE.MeshStandardMaterial({ color: COLOR.syt, roughness: 0.5, transparent: true }),
    sytp: new THREE.MeshStandardMaterial({ color: COLOR.sytp, roughness: 0.5, transparent: true }),
    ca: new THREE.MeshStandardMaterial({ color: COLOR.ca, emissive: COLOR.ca, emissiveIntensity: 0.6, roughness: 0.3, transparent: true }),
    insulin: new THREE.MeshStandardMaterial({ color: '#e9cf92', roughness: 0.45 }),
    atom: new THREE.MeshStandardMaterial({ roughness: 0.35 }),
    bond: new THREE.MeshStandardMaterial({ color: '#9a9a9a', roughness: 0.4 }),
    dash: new THREE.LineDashedMaterial({ color: '#ffe066', dashSize: 0.5, gapSize: 0.35, toneMapped: false }),
  }), []);
  const membrane = useMemo(() => new THREE.Mesh(new THREE.BufferGeometry(), mats.membrane), [mats]);
  membrane.raycast = () => null;

  // Atoms drawn one by one: the zero layer, the Syt1 contact atoms, the Ca2+-binding aspartates.
  const atomSets = useMemo(() => {
    const sets = [S.zeroLayer, S.sytContacts, S.sytCaAsp] as const;
    return sets.map((set) => ({
      atoms: set.atoms,
      bonds: 'bonds' in set ? set.bonds : [],
      pairs: 'hbonds' in set ? set.hbonds : 'pairs' in set ? set.pairs : [],
    }));
  }, [S]);
  const atomRefs = [useRef<THREE.InstancedMesh>(null), useRef<THREE.InstancedMesh>(null), useRef<THREE.InstancedMesh>(null)];
  const bondRefs = [useRef<THREE.InstancedMesh>(null), useRef<THREE.InstancedMesh>(null), useRef<THREE.InstancedMesh>(null)];
  const dashGeo = useMemo(() => [new THREE.BufferGeometry(), new THREE.BufferGeometry()], []);
  const dashRefs = [useRef<THREE.LineSegments>(null), useRef<THREE.LineSegments>(null)];
  useEffect(() => {
    const m4 = new THREE.Matrix4();
    const c = new THREE.Color();
    const up = new THREE.Vector3(0, 1, 0);
    atomSets.forEach((set, k) => {
      const atoms = atomRefs[k].current, bonds = bondRefs[k].current;
      if (!atoms || !bonds) return;
      set.atoms.forEach((a, i) => {
        const r = a.name === 'CA' ? 0.0 : 0.38;
        atoms.setMatrixAt(i, m4.makeScale(r, r, r).setPosition(...a.xyz));
        c.set(a.el === 'C' ? (COLOR[a.role as keyof typeof COLOR] ?? (a.role.startsWith('syt') ? COLOR.syt : '#cccccc')) : ELEMENT[a.el] ?? '#cccccc');
        if (a.el === 'C') c.lerp(new THREE.Color('#ffffff'), 0.25);
        atoms.setColorAt(i, c);
      });
      atoms.count = set.atoms.length;
      atoms.instanceMatrix.needsUpdate = true;
      if (atoms.instanceColor) atoms.instanceColor.needsUpdate = true;
      set.bonds.forEach(([i, j], n) => {
        const a = new THREE.Vector3(...set.atoms[i].xyz), b = new THREE.Vector3(...set.atoms[j].xyz);
        const d = b.clone().sub(a);
        bonds.setMatrixAt(n, m4.compose(a.add(b).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(up, d.clone().normalize()), new THREE.Vector3(0.14, d.length(), 0.14)));
      });
      bonds.count = set.bonds.length;
      bonds.instanceMatrix.needsUpdate = true;
      if (k < 2) {
        const pos = new Float32Array(set.pairs.length * 6);
        set.pairs.forEach((p, n) => pos.set([...set.atoms[p.i].xyz, ...set.atoms[p.j].xyz], n * 6));
        dashGeo[k].setAttribute('position', new THREE.BufferAttribute(pos, 3));
        dashRefs[k].current?.computeLineDistances();
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atomSets, dashGeo]);

  const munc18Ref = useRef<THREE.Mesh>(null);
  const sytRef = useRef<THREE.Mesh>(null);
  const sytpRef = useRef<THREE.Mesh>(null);
  const caRef = useRef<THREE.InstancedMesh>(null);
  const insulinRef = useRef<THREE.InstancedMesh>(null);
  const atomGroups = [useRef<THREE.Group>(null), useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  const last = useRef({ key: '', membrane: '' });

  useFrame(() => {
    const s = stepOf(LEVEL);
    const t = current ? (performance.now() - s.at) / 1000 : 99;
    const p = pose(S, P, Rg, step, t);
    // Rebuild only while something moves (the steps settle within about seven seconds; step 5 keeps the insulin moving).
    const key = `${step}|${Rg}|${t < 7.5 ? Math.round(t * 60) : 'rest'}`;
    if (key !== last.current.key) {
      last.current.key = key;
      const mkey = `${Rg}|${Math.round(p.gap * 2)}|${Math.round(p.pore * 2)}`;
      if (mkey !== last.current.membrane) {
        last.current.membrane = mkey;
        membrane.geometry.dispose();
        membrane.geometry = membraneGeometry(S, Rg, { gap: p.gap, pore: p.pore });
      }
      chains.stx.set(p.stx, p.stxOpacity);
      chains.stxN.set(step === 2 ? P.templN : null, p.munc18.opacity);
      // Unbound VAMP2 and SNAP-25 have no fixed structure: drawn thin.
      chains.vamp2.set(p.vamp2, p.stxOpacity, p.vampLoose ? 1.1 : 2.3);
      chains.sn1.set(p.sn1, p.snOpacity, p.snLoose ? 1.1 : 2.3);
      chains.sn2.set(p.sn2, p.snOpacity, p.snLoose ? 1.1 : 2.3);
      chains.cpx.set(p.cpx > 0.01 ? P.cpx : null, p.cpx);
      const cisMaps = [P.cis.vamp2, P.cis.stx, P.cis.sn1, P.cis.sn2];
      chains.cis.forEach((c, k) => c.set(p.cis > 0.01 ? cisMaps[k] : null, p.cis));
      // Munc18: between its place in the closed complex and in the template complex (a rigid move).
      const m = munc18Ref.current;
      if (m) {
        m.visible = p.munc18.opacity > 0.01;
        const a = new THREE.Vector3(), qa = new THREE.Quaternion(), sa = new THREE.Vector3();
        P.munc18Closed.decompose(a, qa, sa);
        m.position.copy(a.multiplyScalar(p.munc18.closed));
        m.quaternion.copy(new THREE.Quaternion().slerp(qa, p.munc18.closed));
        m.position.y += 30 * (1 - p.munc18.opacity);
        mats.munc18.opacity = 0.42 * p.munc18.opacity;
      }
      for (const [ref, mat, k] of [[sytRef, mats.syt, 1], [sytpRef, mats.sytp, -1]] as const) {
        if (!ref.current) continue;
        ref.current.visible = p.syt > 0.01;
        ref.current.position.set(0, 0, -25 * k * (1 - p.syt));
        // See-through, so the bundle and the contact atoms behind the C2B domains stay visible.
        mat.opacity = 0.62 * p.syt;
        mat.depthWrite = false;
      }
      const groups = atomGroups.map((r) => r.current);
      if (groups[0]) groups[0].visible = step === 2 && p.contacts > 0;
      if (groups[1]) groups[1].visible = step === 3 && p.syt > 0.95;
      if (groups[2]) groups[2].visible = p.ca > 0.05;
    }
    const now = performance.now() / 1000;
    if (caRef.current) {
      const m4 = new THREE.Matrix4();
      const pulse = 0.9 + 0.15 * Math.sin(now * 5);
      P.caSites.forEach((c, i) => caRef.current!.setMatrixAt(i, m4.makeScale(1.4 * pulse * p.ca, 1.4 * pulse * p.ca, 1.4 * pulse * p.ca).setPosition(c)));
      caRef.current.count = p.ca > 0.01 ? P.caSites.length : 0;
      caRef.current.instanceMatrix.needsUpdate = true;
      mats.ca.opacity = p.ca;
    }
    if (insulinRef.current) {
      const mesh = insulinRef.current;
      const m4 = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const n = p.insulin ? 5 : 0;
      for (let i = 0; i < n; i++) {
        const u = ((t - 4) / 7 + i / n) % 1;
        const from = new THREE.Vector3(-60 + 25 * i, p.gap + S.membrane + 120, -25 - 8 * i);
        const mid = new THREE.Vector3(0, p.gap / 2, -12);
        const to = new THREE.Vector3(-140 + 60 * i, -230, -30 - 10 * i);
        const pos = u < 0.5 ? from.clone().lerp(mid, u * 2) : mid.clone().lerp(to, (u - 0.5) * 2);
        q.setFromEuler(new THREE.Euler(now * 0.3 + i, now * 0.2, i));
        const sc = Math.min(1, u * 10, (1 - u) * 10);
        mesh.setMatrixAt(i, m4.compose(pos, q, new THREE.Vector3(sc, sc, sc)));
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
    }
  });

  // Bring the part a step is about to the middle of the view.
  useEffect(() => {
    if (!current) return;
    // Targets sit left of the part shown, so it lands between the simulation panel and the text panel.
    // The last step is seen side on, looking at the cut face, so the pore's cross-section shows.
    const views: [THREE.Vector3, number, THREE.Vector3?][] = [
      [new THREE.Vector3(25, 40, -45), 320],
      [new THREE.Vector3(25, 40, -45), 320],
      [new THREE.Vector3(32, 25, -40), 250],
      [new THREE.Vector3(35, 22, -40), 280],
      [new THREE.Vector3(-15, 0, -20), 460, new THREE.Vector3(0.12, 0.12, 1)],
    ];
    lookAt(...views[step]);
  }, [current, step]);

  const lab = current ? labels(step, P, S, Rg) : [];
  const surf = data.snareSurfaces;
  return (
    <group>
      <primitive object={membrane} />
      <primitive object={chains.stx.mesh} />
      <primitive object={chains.stxN.mesh} />
      <primitive object={chains.vamp2.mesh} />
      <primitive object={chains.sn1.mesh} />
      <primitive object={chains.sn2.mesh} />
      <primitive object={chains.cpx.mesh} />
      {chains.cis.map((c, k) => <primitive key={k} object={c.mesh} />)}
      <mesh ref={munc18Ref} geometry={surf.Munc18.parts[0].geometry} material={mats.munc18} raycast={() => null} renderOrder={2} />
      <mesh ref={sytRef} geometry={surf['Syt1-C2B'].parts[0].geometry} material={mats.syt} raycast={() => null} />
      <mesh ref={sytpRef} geometry={surf['Syt1-C2B-primary'].parts[0].geometry} material={mats.sytp} raycast={() => null} />
      <instancedMesh ref={caRef} args={[undefined, mats.ca, 8]} count={0} raycast={() => null} frustumCulled={false}>
        <sphereGeometry args={[1, 16, 12]} />
      </instancedMesh>
      <instancedMesh ref={insulinRef} args={[data.granuleProteins.hexamer.parts[0].geometry, mats.insulin, 5]} count={0} raycast={() => null} frustumCulled={false} />
      {atomSets.map((set, k) => (
        <group key={k} ref={atomGroups[k]} visible={false}>
          <instancedMesh ref={atomRefs[k]} args={[undefined, mats.atom, Math.max(1, set.atoms.length)]} raycast={() => null} frustumCulled={false}>
            <sphereGeometry args={[1, 12, 10]} />
          </instancedMesh>
          <instancedMesh ref={bondRefs[k]} args={[undefined, mats.bond, Math.max(1, set.bonds.length)]} raycast={() => null} frustumCulled={false}>
            <cylinderGeometry args={[1, 1, 1, 8]} />
          </instancedMesh>
          {k < 2 && <lineSegments ref={dashRefs[k]} geometry={dashGeo[k]} material={mats.dash} raycast={() => null} frustumCulled={false} />}
        </group>
      ))}
      {/* A fixed set of label slots: changing steps changes their text instead of mounting new ones. */}
      {Array.from({ length: LABEL_SLOTS }, (_, k) => {
        const l = lab[k];
        return (
          <Html key={k} position={l ? l.p : ORIGIN} center style={{ pointerEvents: 'none', display: l ? 'block' : 'none' }}>
            <span className={l?.strong ? 'atom-label strong' : 'atom-label'}>{l?.text ?? ''}</span>
          </Html>
        );
      })}
    </group>
  );
}
