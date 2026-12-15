// One insulin granule, cut in half (1 unit = 1 nm). The camera-facing half (z > 0) is removed.
//   Membrane: a lipid bilayer, 5 nm (typical value, not measured on granules).
//   Dense core: insulin hexamers on the crystal lattice of PDB 1MSO; only the layer at the cut face is drawn
//     hexamer by hexamer (engine/granule.ts), the rest of the core is a plain surface behind it.
//   In the membrane: V-ATPase (PDB 6WM2, human) pumps H+ into the granule; ZnT8 (PDB 6XPE, human) swaps
//     Zn2+ in for H+ out. Their numbers per granule are not known: the counts here are illustrative.
// The ion traffic is slowed down and its rate is illustrative.
// A docked granule (engine/anchors.ts dockGranules) sits on the plasma membrane: a patch of it is drawn below,
// with the fusion site (a level of its own) where the two membranes are closest.
import { Html } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { contactIndex, contactPoint, granuleDiameter, isDocked } from '../engine/anchors';
import { getData } from '../engine/data';
import { CONTACT_RADIUS_NM, GRANULE_VIEW_DIR, LATTICE_ROT, MEMBRANE_NM, SLAB_NM, granuleGeometry } from '../engine/granule';
import { withCutaway } from '../engine/pocket';
import type { SceneProps } from './types';
import { rng } from './util';

/** Illustrative: no per-granule counts were found (synaptic vesicles carry 1-2 V-ATPases, Takamori 2006). */
export const VATPASE_PER_GRANULE = 10;
export const ZNT8_PER_GRANULE = 40;

const HEX_COLOR = new THREE.Color('#e9cf92');
const HEX_HOVER = new THREE.Color('#fff7c2');
/** Neighbours around a hexamer being looked at: darker, so the one in front stands out. */
const HEX_DIM = new THREE.Color('#5e5236');
const ION = { h: '#ff4d6d', zn: '#9fb3c8' };
const Y = new THREE.Vector3(0, 1, 0);

interface Site {
  /** Position on the membrane mid-plane and outward normal (towards the cytosol). */
  p: THREE.Vector3;
  n: THREE.Vector3;
  matrix: THREE.Matrix4;
}

/** Random points on the kept half (z < 0) of a sphere, at least `gap` apart. */
function placeOnSphere(seed: number, count: number, radius: number, gap: number, taken: THREE.Vector3[]): Site[] {
  const r = rng(seed);
  const out: Site[] = [];
  for (let tries = 0; out.length < count && tries < count * 200; tries++) {
    const n = new THREE.Vector3(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1);
    if (n.lengthSq() > 1 || n.lengthSq() < 1e-4) continue;
    n.normalize();
    if (n.z > -0.08) continue; // keep clear of the cut
    if (n.y < -0.9) continue; // and of the fusion site at the bottom
    const p = n.clone().multiplyScalar(radius);
    if (taken.some((q) => q.distanceTo(p) < gap)) continue;
    taken.push(p);
    const q = new THREE.Quaternion().setFromUnitVectors(Y, n).multiply(new THREE.Quaternion().setFromAxisAngle(Y, r() * Math.PI * 2));
    out.push({ p, n, matrix: new THREE.Matrix4().compose(p, q, new THREE.Vector3(0.1, 0.1, 0.1)) });
  }
  return out;
}

interface Ion {
  kind: 'h' | 'zn';
  path: THREE.Vector3[];
  start: number;
  duration: number;
}

const POOL = 400;
/** Radius of the plasma-membrane patch drawn under a docked granule, beyond the granule outline (nm). */
const PM_REACH = 420;

/** A slab of membrane (thickness t, top face at y = 0, radius r) cut in half at z = 0, with its cut face. */
function membraneSlab(r: number, t: number): THREE.BufferGeometry[] {
  const profile = [new THREE.Vector2(0, -t), new THREE.Vector2(r, -t), new THREE.Vector2(r, 0), new THREE.Vector2(0, 0)];
  const body = new THREE.LatheGeometry(profile, 128, Math.PI / 2, Math.PI);
  const cap = new THREE.PlaneGeometry(2 * r, t);
  cap.translate(0, -t / 2, 0);
  return [body, cap];
}

export function GranuleScene({ role, hidden, hover, instance }: SceneProps) {
  const data = getData();
  const diameter = granuleDiameter(instance);
  const geo = useMemo(() => granuleGeometry(diameter), [diameter]);
  const R = geo.radius;
  const mid = R - MEMBRANE_NM / 2;
  const hexGeometry = data.granuleProteins.hexamer.parts[0].geometry;

  const shell = useMemo(() => {
    const outer = new THREE.SphereGeometry(R, 96, 48, Math.PI, Math.PI);
    const inner = new THREE.SphereGeometry(R - MEMBRANE_NM, 96, 48, Math.PI, Math.PI);
    const rim = new THREE.RingGeometry(R - MEMBRANE_NM, R, 160);
    const coreR = geo.coreRadius;
    const core = new THREE.SphereGeometry(coreR, 96, 48, Math.PI, Math.PI);
    const coreFace = new THREE.CircleGeometry(Math.sqrt(coreR * coreR - SLAB_NM * SLAB_NM), 160);
    coreFace.translate(0, 0, -SLAB_NM);
    return { outer, inner, rim, core, coreFace };
  }, [R, geo.coreRadius]);

  // Membranes are not drawn around the fusion site while that level draws it in detail (contactClip).
  const contactClip = useMemo(() => ({ uClipCenter: { value: new THREE.Vector3() }, uClipEnd: { value: new THREE.Vector3() }, uClipRadius: { value: 0 } }), []);
  const mats = useMemo(() => ({
    membrane: withCutaway(new THREE.MeshStandardMaterial({ color: '#c9b8e8', roughness: 0.6 }), contactClip),
    membraneInner: withCutaway(new THREE.MeshStandardMaterial({ color: '#a996cf', roughness: 0.7, side: THREE.BackSide }), contactClip),
    rim: withCutaway(new THREE.MeshStandardMaterial({ color: '#e7dcff', roughness: 0.5, side: THREE.DoubleSide }), contactClip),
    pm: withCutaway(new THREE.MeshStandardMaterial({ color: '#8fb6cc', roughness: 0.6, side: THREE.DoubleSide }), contactClip),
    pmCap: withCutaway(new THREE.MeshStandardMaterial({ color: '#c3dbe8', roughness: 0.5, side: THREE.DoubleSide }), contactClip),
    site: new THREE.MeshBasicMaterial({ color: '#ffb347', transparent: true, opacity: 0.85, toneMapped: false }),
    core: new THREE.MeshStandardMaterial({ color: '#cdb47a', roughness: 0.55 }),
    coreFace: new THREE.MeshStandardMaterial({ color: '#8f7a4a', roughness: 0.7 }),
    hexamer: new THREE.MeshStandardMaterial({ roughness: 0.45 }),
    v1: new THREE.MeshStandardMaterial({ color: '#4fb39a', roughness: 0.5 }),
    vo: new THREE.MeshStandardMaterial({ color: '#2f7f6d', roughness: 0.5 }),
    znt8: new THREE.MeshStandardMaterial({ color: '#d98c5f', roughness: 0.5 }),
    ions: new THREE.MeshBasicMaterial({ toneMapped: false }),
  }), [contactClip]);

  // A docked granule: the plasma membrane under it and the fusion site.
  const docked = isDocked(instance);
  const cIdx = contactIndex(instance);
  const site = useMemo(() => contactPoint(instance), [instance]);
  const pm = useMemo(() => membraneSlab(R + PM_REACH, MEMBRANE_NM), [R]);
  const siteRing = useMemo(() => new THREE.TorusGeometry(10, 1.6, 12, 48), []);
  const groupRef = useRef<THREE.Group>(null);
  useFrame(() => {
    const g = groupRef.current;
    if (!g) return;
    if (docked && hidden === cIdx) {
      contactClip.uClipCenter.value.copy(site).applyMatrix4(g.matrixWorld);
      contactClip.uClipRadius.value = CONTACT_RADIUS_NM * new THREE.Vector3().setFromMatrixColumn(g.matrixWorld, 0).length();
    } else contactClip.uClipRadius.value = 0;
  });

  // Membrane proteins.
  const proteins = useMemo(() => {
    const taken: THREE.Vector3[] = [];
    const area = 0.5; // the kept half
    const vat = placeOnSphere(31, Math.round(VATPASE_PER_GRANULE * area), mid, 30, taken);
    const znt = placeOnSphere(37, Math.round(ZNT8_PER_GRANULE * area), mid, 12, taken);
    return { vat, znt };
  }, [mid]);

  // Hexamers at the cut face.
  const hexRef = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = hexRef.current;
    if (!mesh) return;
    const m = new THREE.Matrix4();
    const s = new THREE.Vector3();
    geo.centers.forEach((c, i) => {
      s.setScalar(i === hidden ? 0 : 0.1);
      mesh.setMatrixAt(i, m.compose(c, LATTICE_ROT, s));
      mesh.setColorAt(i, role === 'parent' ? HEX_DIM : role === 'current' && i === hover ? HEX_HOVER : HEX_COLOR);
    });
    mesh.count = geo.centers.length;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor!.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [geo, hidden, hover, role]);

  const vRefs = [useRef<THREE.InstancedMesh>(null), useRef<THREE.InstancedMesh>(null)];
  const zRef = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    for (const r of vRefs) {
      if (!r.current) continue;
      proteins.vat.forEach((s, i) => r.current!.setMatrixAt(i, s.matrix));
      r.current.instanceMatrix.needsUpdate = true;
      r.current.computeBoundingSphere();
    }
    if (zRef.current) {
      proteins.znt.forEach((s, i) => zRef.current!.setMatrixAt(i, s.matrix));
      zRef.current.instanceMatrix.needsUpdate = true;
      zRef.current.computeBoundingSphere();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proteins]);

  // Ion traffic (illustrative rate, slowed): each V-ATPase sends an H+ in now and then; each ZnT8 takes
  // a Zn2+ in and lets an H+ out at the same time (it is a Zn2+/H+ exchanger).
  const ionRef = useRef<THREE.InstancedMesh>(null);
  const ions = useMemo(() => ({ list: [] as Ion[], nextV: 0, nextZ: 0 }), []);
  useFrame((state) => {
    const mesh = ionRef.current;
    if (!mesh) return;
    const now = state.clock.elapsedTime;
    if (role !== 'current') {
      mesh.count = 0;
      return;
    }
    const cross = (s: Site, inward: boolean, jitter: number, r: () => number) => {
      const t = new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).projectOnPlane(s.n).multiplyScalar(jitter);
      const out = s.p.clone().addScaledVector(s.n, 7).add(t);
      const inn = s.p.clone().addScaledVector(s.n, -6).add(t);
      const deep = s.p.clone().addScaledVector(s.n, -6 - 6 * r()).add(t.clone().multiplyScalar(2));
      const far = s.p.clone().addScaledVector(s.n, 14 + 6 * r()).add(t.clone().multiplyScalar(2));
      return inward ? [far, out, inn, deep] : [deep, inn, out, far];
    };
    const r = Math.random;
    if (now > ions.nextV && proteins.vat.length) {
      ions.nextV = now + 0.25;
      const s = proteins.vat[Math.floor(r() * proteins.vat.length)];
      ions.list.push({ kind: 'h', path: cross(s, true, 30, r), start: now, duration: 2.2 });
    }
    if (now > ions.nextZ && proteins.znt.length) {
      ions.nextZ = now + 0.35;
      const s = proteins.znt[Math.floor(r() * proteins.znt.length)];
      ions.list.push({ kind: 'zn', path: cross(s, true, 6, r), start: now, duration: 2.6 });
      ions.list.push({ kind: 'h', path: cross(s, false, 6, r), start: now, duration: 2.6 });
    }
    ions.list = ions.list.filter((i) => now - i.start < i.duration).slice(-POOL);
    const m = new THREE.Matrix4();
    const p = new THREE.Vector3();
    const c = new THREE.Color();
    ions.list.forEach((ion, k) => {
      const u = (now - ion.start) / ion.duration;
      const seg = Math.min(2, Math.floor(u * 3));
      p.copy(ion.path[seg]).lerp(ion.path[seg + 1], u * 3 - seg);
      const size = (ion.kind === 'zn' ? 1.6 : 1.1) * Math.min(1, 6 * (1 - u), 6 * u);
      mesh.setMatrixAt(k, m.makeScale(size, size, size).setPosition(p));
      mesh.setColorAt(k, c.set(ION[ion.kind]));
    });
    mesh.count = ions.list.length;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  });

  // Label the copy that faces the viewer best.
  const facing = (list: Site[]) => list.reduce<Site | undefined>((b, x) => (!b || x.n.dot(GRANULE_VIEW_DIR) > b.n.dot(GRANULE_VIEW_DIR) ? x : b), undefined);
  const vatLabel = facing(proteins.vat)?.p.clone().multiplyScalar(1 + 26 / R);
  const zntLabel = facing(proteins.znt)?.p.clone().multiplyScalar(1 + 11 / R);
  const labels = [
    ...(vatLabel ? [{ p: vatLabel, text: 'V-ATPase：把 H⁺ 泵进颗粒' }] : []),
    ...(zntLabel ? [{ p: zntLabel, text: 'ZnT8：Zn²⁺ 进、H⁺ 出' }] : []),
    { p: new THREE.Vector3(0, -R * 0.35, 0), text: '致密核心：胰岛素六聚体晶体（排列示意）' },
    { p: new THREE.Vector3(-R * 0.72, R * 0.72, 0), text: '颗粒膜' },
  ];
  const dockLabels = [
    { p: site.clone().add(new THREE.Vector3(0, -16, 0)), text: '融合位点：SNARE 复合体（点这里放大）' },
    { p: site.clone().add(new THREE.Vector3(-R * 0.9, -12, 0)), text: '质膜（细胞外在下方）' },
  ];

  return (
    <group ref={groupRef}>
      <mesh geometry={shell.outer} material={mats.membrane} />
      <mesh geometry={shell.inner} material={mats.membraneInner} />
      <mesh geometry={shell.rim} material={mats.rim} />
      <mesh geometry={shell.core} material={mats.core} />
      <mesh geometry={shell.coreFace} material={mats.coreFace} />
      <instancedMesh
        key={geo.centers.length}
        ref={hexRef}
        args={[hexGeometry, mats.hexamer, geo.centers.length]}
        userData={{ anchorLevel: 'granule' }}
      />
      <instancedMesh ref={vRefs[0]} args={[data.granuleProteins['V-ATPase'].parts[0].geometry, mats.v1, Math.max(1, proteins.vat.length)]} count={proteins.vat.length} />
      <instancedMesh ref={vRefs[1]} args={[data.granuleProteins['V-ATPase'].parts[1].geometry, mats.vo, Math.max(1, proteins.vat.length)]} count={proteins.vat.length} />
      <instancedMesh ref={zRef} args={[data.granuleProteins.ZnT8.parts[0].geometry, mats.znt8, Math.max(1, proteins.znt.length)]} count={proteins.znt.length} />
      <instancedMesh ref={ionRef} args={[undefined, mats.ions, POOL]} raycast={() => null} frustumCulled={false}>
        <sphereGeometry args={[1, 10, 8]} />
      </instancedMesh>
      <group position={site} visible={docked}>
        <mesh geometry={pm[0]} material={mats.pm} />
        <mesh geometry={pm[1]} material={mats.pmCap} />
        <mesh
          geometry={siteRing}
          material={mats.site}
          rotation={[Math.PI / 2, 0, 0]}
          position={[0, 2, 0]}
          visible={hidden !== cIdx}
          scale={role === 'current' && hover === cIdx ? 1.35 : 1}
          userData={{ anchorLevel: 'granule', anchorIndex: cIdx }}
        />
      </group>
      {dockLabels.map((l) => (
        <Html key={l.text} position={l.p} center style={{ pointerEvents: 'none', display: role === 'current' && docked ? 'block' : 'none' }}>
          <span className="scene-label">{l.text}</span>
        </Html>
      ))}
      {/* Labels stay mounted and are only hidden, so moving between levels does not mount and unmount them. */}
      {labels.map((l) => (
        <Html key={l.text} position={l.p} center style={{ pointerEvents: 'none', display: role === 'current' ? 'block' : 'none' }}>
          <span className="scene-label">{l.text}</span>
        </Html>
      ))}
    </group>
  );
}
