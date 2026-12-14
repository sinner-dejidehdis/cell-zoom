// One insulin hexamer (1 unit = 1 angstrom), PDB 1MSO: six insulin molecules (each an A chain and a B chain)
// held by two Zn2+ ions. Backbones are drawn as tubes through the C-alpha atoms; the residues that matter for
// the step on show are drawn atom by atom, with the bonds and distances computed from the structure
// (tools/pdb/build_granule.py). Moving parts apart (assembly, dissociation) is an illustration: only the
// assembled hexamer is a measured structure.
import { Html } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { lookAt } from '../engine/Controller';
import { getData, type HexamerData } from '../engine/data';
import { stepOf, useSim } from '../engine/store';
import type { SceneProps } from './types';

/** Monomer colours: one hue per dimer, two shades within it. A chains are drawn lighter than B chains. */
const MONO_COLOR = ['#3fb6a8', '#2a8a80', '#6d9cf0', '#4467b8', '#bb82e8', '#8a55b8'].map((c) => new THREE.Color(c));
const ELEMENT: Record<string, string> = { N: '#4a6cff', O: '#ff3b3b', S: '#ffe14d' };
const ZN_COLOR = '#b9c2d6';

type End = { atom: number } | { zn: number } | { water: [number, number] };
interface View {
  show: boolean[];
  residues: [number, 'A' | 'B', number][];
  lines: { a: End; b: End; color: string }[];
  zinc: boolean;
  labels: { at: End | THREE.Vector3; text: string; strong?: boolean }[];
}

function residueKey(mono: number, ab: string, resi: number) {
  return `${mono}${ab}${resi}`;
}

function prepare(H: HexamerData) {
  const n = H.atoms.el.length;
  const pos = new Float32Array(H.atoms.pos);
  const at = (i: number) => new THREE.Vector3(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
  const byResidue = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const k = residueKey(H.atoms.mono[i], H.atoms.ab[i], H.atoms.resi[i]);
    (byResidue.get(k) ?? byResidue.set(k, []).get(k)!).push(i);
  }
  const find = (mono: number, ab: string, resi: number, name: string) =>
    (byResidue.get(residueKey(mono, ab, resi)) ?? []).find((i) => H.atoms.name[i] === name) ?? -1;
  // Centroids, and the directions parts move along when they come apart.
  const sum = Array.from({ length: 6 }, () => new THREE.Vector3());
  const cnt = new Array(6).fill(0);
  for (let i = 0; i < n; i++) {
    sum[H.atoms.mono[i]].add(at(i));
    cnt[H.atoms.mono[i]]++;
  }
  const monoC = sum.map((s, m) => s.divideScalar(cnt[m]));
  const dimerC = [0, 1, 2].map((k) => monoC[2 * k].clone().add(monoC[2 * k + 1]).multiplyScalar(0.5));
  const dimerDir = dimerC.map((c) => new THREE.Vector3(c.x, c.y, 0).normalize());
  const monoDir = monoC.map((c, m) => c.clone().sub(dimerC[m >> 1]).normalize());
  // Backbone traces: one per chain, through the C-alpha atoms in sequence order.
  const traces: { mono: number; ab: 'A' | 'B'; points: THREE.Vector3[] }[] = [];
  for (let m = 0; m < 6; m++) {
    for (const ab of ['A', 'B'] as const) {
      const idx: number[] = [];
      for (let i = 0; i < n; i++) if (H.atoms.mono[i] === m && H.atoms.ab[i] === ab && H.atoms.name[i] === 'CA') idx.push(i);
      idx.sort((x, y) => H.atoms.resi[x] - H.atoms.resi[y]);
      traces.push({ mono: m, ab, points: idx.map(at) });
    }
  }
  return { n, pos, at, byResidue, find, monoC, dimerC, dimerDir, monoDir, traces };
}

type Prep = ReturnType<typeof prepare>;

/** What each mechanism step shows. The texts are in the language file (levels.insulinHexamer.steps). */
function views(H: HexamerData, P: Prep): View[] {
  const all = [true, true, true, true, true, true];
  const resOf = (i: number): [number, 'A' | 'B', number] => [H.atoms.mono[i], H.atoms.ab[i] as 'A' | 'B', H.atoms.resi[i]];
  // 0. One insulin molecule and its three disulfide bridges.
  const cys: [number, 'A' | 'B', number][] = [[0, 'A', 6], [0, 'A', 7], [0, 'A', 11], [0, 'A', 20], [0, 'B', 7], [0, 'B', 19]];
  const ss = (a: [string, number], b: [string, number]) => {
    const i = P.find(0, a[0], a[1], 'SG');
    const j = P.find(0, b[0], b[1], 'SG');
    return P.at(i).add(P.at(j)).multiplyScalar(0.5);
  };
  const v0: View = {
    show: [true, false, false, false, false, false], residues: cys, lines: [], zinc: false,
    labels: [
      { at: ss(['A', 6], ['A', 11]), text: 'A6–A11' },
      { at: ss(['A', 7], ['B', 7]), text: 'A7–B7' },
      { at: ss(['A', 20], ['B', 19]), text: 'A20–B19' },
      { at: { atom: P.find(0, 'A', 1, 'CA') }, text: 'A 链 N 端', strong: true },
      { at: { atom: P.find(0, 'B', 30, 'CA') }, text: 'B 链 C 端', strong: true },
    ],
  };
  // 1. Two molecules pair up: B24-B26 form an antiparallel beta sheet across the dimer.
  const hb = H.dimerHbonds.filter((h) => H.atoms.mono[h.i] < 2 && H.atoms.mono[h.j] < 2);
  const res1 = new Map<string, [number, 'A' | 'B', number]>();
  for (const m of [0, 1]) for (const r of [12, 16, 24, 25, 26]) res1.set(residueKey(m, 'B', r), [m, 'B', r]);
  for (const h of hb) for (const i of [h.i, h.j]) res1.set(residueKey(...resOf(i)), resOf(i));
  const sheet = P.at(P.find(0, 'B', 25, 'CA')).add(P.at(P.find(1, 'B', 25, 'CA'))).multiplyScalar(0.5);
  const v1: View = {
    show: [true, true, false, false, false, false], residues: [...res1.values()], zinc: false,
    lines: hb.map((h) => ({ a: { atom: h.i }, b: { atom: h.j }, color: '#ffe066' })),
    labels: [
      { at: sheet, text: 'B24–B26 反平行 β 折叠：4 条主链氢键 2.9–3.0 Å', strong: true },
      { at: { atom: P.find(0, 'B', 24, 'CZ') }, text: 'PheB24' },
      { at: { atom: P.find(0, 'B', 26, 'OH') }, text: 'TyrB26' },
      { at: { atom: P.find(0, 'B', 12, 'CB') }, text: 'ValB12' },
    ],
  };
  // 2. Three dimers around two Zn2+, each held by three HisB10 and three waters.
  const his: [number, 'A' | 'B', number][] = [0, 1, 2, 3, 4, 5].map((m) => [m, 'B', 10]);
  const zlines: View['lines'] = [];
  H.zinc.forEach((z, k) => {
    z.his.forEach((h) => zlines.push({ a: { zn: k }, b: { atom: h.atom }, color: '#c8d2ff' }));
    z.waters.forEach((_, w) => zlines.push({ a: { zn: k }, b: { water: [k, w] }, color: '#ff9a9a' }));
  });
  const z0 = H.zinc[0];
  const v2: View = {
    show: all, residues: his, lines: zlines, zinc: true,
    labels: [
      { at: { zn: 0 }, text: `Zn²⁺：3 个 HisB10（${z0.his[0].d.toFixed(2)} Å）+ 3 个水（${z0.waters[0]?.d.toFixed(2)} Å）`, strong: true },
      { at: { zn: 1 }, text: 'Zn²⁺', strong: true },
      { at: { atom: z0.his[0].atom }, text: 'HisB10' },
    ],
  };
  // 3. In the granule: hexamers pack into a crystal (the neighbours are the granule around).
  const v3: View = { show: all, residues: his, lines: zlines, zinc: true, labels: [{ at: { zn: 0 }, text: 'Zn²⁺', strong: true }] };
  // 4. After release: the crystal dissolves, the hexamer falls apart into dimers and monomers (animated, illustrative).
  const v4: View = { show: all, residues: [], lines: [], zinc: true, labels: [] };
  return [v0, v1, v2, v3, v4];
}

const LABEL_SLOTS = 6;
const ORIGIN = new THREE.Vector3();
const PLAIN: View = { show: [true, true, true, true, true, true], residues: [], lines: [], zinc: true, labels: [] };

const ease = (u: number) => {
  const t = THREE.MathUtils.clamp(u, 0, 1);
  return t * t * (3 - 2 * t);
};
const DIMER_GAP = 22; // angstrom, how far the parts are drawn apart (illustrative)
const MONO_GAP = 16;
const CYCLE = 8; // seconds, dissociation loop

/** Per-monomer offsets and the zinc fade for a step at time t (s) after the step changed. */
function layout(step: number, from: number, t: number, P: Prep, offsets: THREE.Vector3[]): number {
  let dimerSep = [0, 0, 0];
  let monoSep = [0, 0, 0, 0, 0, 0];
  let zinc = 1;
  if (step === 1 && from < 1) monoSep[1] = 1 - ease(t / 1.4);
  if (step === 2 && from < 2) {
    dimerSep = [0, 1 - ease(t / 1.6), 1 - ease(t / 1.6)];
    zinc = ease((t - 1.2) / 0.6);
  }
  if (step === 4) {
    const u = t % CYCLE;
    const d = ease((u - 1.2) / 2);
    const m = ease((u - 3.6) / 2);
    const back = 1 - ease((u - 7.2) / 0.8);
    dimerSep = [d, d, d].map((x) => x * back);
    monoSep = monoSep.map(() => m * back);
    zinc = Math.max(1 - ease((u - 0.6) / 1), 1 - back);
  }
  for (let m = 0; m < 6; m++) {
    offsets[m].copy(P.dimerDir[m >> 1]).multiplyScalar(DIMER_GAP * dimerSep[m >> 1]).addScaledVector(P.monoDir[m], MONO_GAP * monoSep[m]);
  }
  return zinc;
}

export function InsulinHexamerScene({ role }: SceneProps) {
  const H = getData().hexamer;
  const P = useMemo(() => prepare(H), [H]);
  const V = useMemo(() => views(H, P), [H, P]);
  const sim = useSim();
  const current = role === 'current';
  const step = current ? (sim.steps['insulin-hexamer']?.i ?? 2) : -1;
  const view = current ? V[step] : PLAIN;

  const tubes = useMemo(
    () =>
      P.traces.map((t) => {
        const curve = new THREE.CatmullRomCurve3(t.points, false, 'centripetal');
        const geometry = new THREE.TubeGeometry(curve, t.points.length * 6, t.ab === 'A' ? 0.5 : 0.6, 8, false);
        const color = MONO_COLOR[t.mono].clone();
        if (t.ab === 'A') color.lerp(new THREE.Color('#ffffff'), 0.35);
        return { mono: t.mono, geometry, material: new THREE.MeshStandardMaterial({ color, roughness: 0.45 }) };
      }),
    [P],
  );

  // Atoms and bonds of the residues on show.
  const sticks = useMemo(() => {
    const keys = new Set(view.residues.map(([m, ab, r]) => residueKey(m, ab, r)));
    const atoms: number[] = [];
    for (const k of keys) for (const i of P.byResidue.get(k) ?? []) atoms.push(i);
    const inSet = new Set(atoms);
    const bonds = H.bonds.filter(([i, j]) => inSet.has(i) && inSet.has(j));
    return { atoms, bonds };
  }, [view, P, H]);

  const atomRef = useRef<THREE.InstancedMesh>(null);
  const bondRef = useRef<THREE.InstancedMesh>(null);
  const znRef = useRef<THREE.InstancedMesh>(null);
  const lineRef = useRef<THREE.LineSegments>(null);
  const groupRefs = useRef<(THREE.Group | null)[]>([]);
  const offsets = useMemo(() => Array.from({ length: 6 }, () => new THREE.Vector3()), []);
  const lineGeometry = useMemo(() => new THREE.BufferGeometry(), []);
  const lineMaterial = useMemo(() => new THREE.LineDashedMaterial({ vertexColors: true, dashSize: 0.35, gapSize: 0.25, toneMapped: false }), []);

  useLayoutEffect(() => {
    const c = new THREE.Color();
    sticks.atoms.forEach((i, k) => {
      const el = H.atoms.el[i];
      if (el === 'C') c.copy(MONO_COLOR[H.atoms.mono[i]]).lerp(new THREE.Color('#ffffff'), 0.25);
      else c.set(ELEMENT[el] ?? '#cccccc');
      atomRef.current?.setColorAt(k, c);
    });
    if (atomRef.current?.instanceColor) atomRef.current.instanceColor.needsUpdate = true;
    const pos = new Float32Array(view.lines.length * 6);
    const col = new Float32Array(view.lines.length * 6);
    view.lines.forEach((l, k) => {
      c.set(l.color);
      col.set([c.r, c.g, c.b, c.r, c.g, c.b], k * 6);
    });
    lineGeometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    lineGeometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
  }, [sticks, view, H, lineGeometry]);

  const end = (e: End, out: THREE.Vector3) => {
    if ('atom' in e) return out.set(P.pos[e.atom * 3], P.pos[e.atom * 3 + 1], P.pos[e.atom * 3 + 2]).add(offsets[H.atoms.mono[e.atom]]);
    if ('zn' in e) return out.set(...H.zinc[e.zn].xyz);
    return out.set(...H.zinc[e.water[0]].waters[e.water[1]].xyz);
  };

  useFrame(() => {
    const s = stepOf('insulin-hexamer');
    const t = (performance.now() - s.at) / 1000;
    const zinc = current ? layout(step, s.from, t, P, offsets) : (offsets.forEach((o) => o.set(0, 0, 0)), 1);
    groupRefs.current.forEach((g, m) => g?.position.copy(offsets[m]));
    const m4 = new THREE.Matrix4();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    if (atomRef.current) {
      sticks.atoms.forEach((i, k) => {
        const r = H.atoms.el[i] === 'S' ? 0.45 : 0.32;
        end({ atom: i }, a);
        atomRef.current!.setMatrixAt(k, m4.makeScale(r, r, r).setPosition(a));
      });
      atomRef.current.count = sticks.atoms.length;
      atomRef.current.instanceMatrix.needsUpdate = true;
    }
    if (bondRef.current) {
      sticks.bonds.forEach(([i, j], k) => {
        end({ atom: i }, a);
        end({ atom: j }, b);
        const d = b.clone().sub(a);
        q.setFromUnitVectors(up, d.clone().normalize());
        bondRef.current!.setMatrixAt(k, m4.compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(0.13, d.length(), 0.13)));
      });
      bondRef.current.count = sticks.bonds.length;
      bondRef.current.instanceMatrix.needsUpdate = true;
    }
    if (znRef.current) {
      const show = view.zinc ? zinc : 0;
      let k = 0;
      H.zinc.forEach((z) => {
        znRef.current!.setMatrixAt(k++, m4.makeScale(0.9 * show, 0.9 * show, 0.9 * show).setPosition(...z.xyz));
        const lines = view.lines.length > 0;
        z.waters.forEach((w) => znRef.current!.setMatrixAt(k++, m4.makeScale(0.3 * (lines ? show : 0), 0.3 * (lines ? show : 0), 0.3 * (lines ? show : 0)).setPosition(...w.xyz)));
      });
      znRef.current.count = k;
      znRef.current.instanceMatrix.needsUpdate = true;
    }
    if (lineRef.current && view.lines.length) {
      const attr = lineGeometry.getAttribute('position') as THREE.BufferAttribute;
      view.lines.forEach((l, k) => {
        end(l.a, a);
        end(l.b, b);
        attr.setXYZ(k * 2, a.x, a.y, a.z);
        attr.setXYZ(k * 2 + 1, b.x, b.y, b.z);
      });
      attr.needsUpdate = true;
      lineGeometry.computeBoundingSphere();
      lineRef.current.computeLineDistances();
      lineRef.current.visible = zinc > 0.99 || !view.zinc;
    }
  });

  const zincColors = useMemo(() => {
    const out: THREE.Color[] = [];
    H.zinc.forEach((z) => {
      out.push(new THREE.Color(ZN_COLOR));
      z.waters.forEach(() => out.push(new THREE.Color('#ff5a5a')));
    });
    return out;
  }, [H]);
  useLayoutEffect(() => {
    zincColors.forEach((c, k) => znRef.current?.setColorAt(k, c));
    if (znRef.current?.instanceColor) znRef.current.instanceColor.needsUpdate = true;
  }, [zincColors]);

  const labelPos = (l: View['labels'][number]) => (l.at instanceof THREE.Vector3 ? l.at : end(l.at, new THREE.Vector3()));

  // Bring the part a step is about to the middle of the view.
  useEffect(() => {
    if (!current) return;
    if (step === 0) lookAt(P.monoC[0], 85);
    else if (step === 1) lookAt(P.dimerC[0], 110);
    else lookAt(new THREE.Vector3(), 140);
  }, [current, step, P]);

  return (
    <group>
      {[0, 1, 2, 3, 4, 5].map((m) => (
        <group key={m} ref={(g) => { groupRefs.current[m] = g; }} visible={view.show[m]}>
          {tubes.filter((t) => t.mono === m).map((t, k) => (
            <mesh key={k} geometry={t.geometry} material={t.material} />
          ))}
        </group>
      ))}
      <instancedMesh ref={atomRef} args={[undefined, undefined, 400]} count={0} raycast={() => null} frustumCulled={false}>
        <sphereGeometry args={[1, 16, 12]} />
        <meshStandardMaterial roughness={0.35} />
      </instancedMesh>
      <instancedMesh ref={bondRef} args={[undefined, undefined, 400]} count={0} raycast={() => null} frustumCulled={false}>
        <cylinderGeometry args={[1, 1, 1, 8]} />
        <meshStandardMaterial color="#9a9a9a" roughness={0.4} />
      </instancedMesh>
      <instancedMesh ref={znRef} args={[undefined, undefined, 16]} raycast={() => null} frustumCulled={false}>
        <sphereGeometry args={[1, 20, 14]} />
        <meshStandardMaterial roughness={0.3} metalness={0.3} />
      </instancedMesh>
      <lineSegments ref={lineRef} geometry={lineGeometry} material={lineMaterial} raycast={() => null} frustumCulled={false} />
      {/* A fixed set of label slots: changing steps changes their text instead of mounting new ones. */}
      {Array.from({ length: LABEL_SLOTS }, (_, k) => {
        const l = current ? view.labels[k] : undefined;
        return (
          <Html key={k} position={l ? labelPos(l) : ORIGIN} center style={{ pointerEvents: 'none', display: l ? 'block' : 'none' }}>
            <span className={l?.strong ? 'atom-label strong' : 'atom-label'}>{l?.text ?? ''}</span>
          </Html>
        );
      })}
    </group>
  );
}
