// Two kinds of contact on the mitochondrion level. Both are drawn as simple shapes: no complete structure
// of either exists, so only their place and their measured distances follow the literature.
//   MICOS at every crista junction: a ring of the Mic10 subcomplex round the junction's neck, and Mic60
//   bridges from the inner boundary membrane to the outer membrane (van der Laan et al. 2016).
//   An ER tubule lying along the outer membrane, held about 10 nm away by tethers: the spacing measured
//   by electron tomography at smooth ER (Csordas et al. 2006). Its diameter and length are illustrative.
// Positions are in the mitochondrion model's glTF frame (Blender (x, y, z) -> (x, z, -y)).
import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { contextDetail } from '../engine/pocket';
import { CRISTA_XS, IBM_RADIUS, MEMBRANE, NM } from './Respirasomes';

const RADIUS = 4.0; // outer membrane, centre of the bilayer
const JUNCTION_BORE = 8 * NM;
/** Blender y where each junction leaves the wall; same list as tools/blender/build_mitochondrion.py. */
const JUNCTION_YS = [0.7, 2.0, -1.2];

/** ER-outer membrane spacing at smooth ER (Csordas et al. 2006). */
export const ER_GAP = 10 * NM;
/** ER tubule radius and the length of the contact: illustrative. */
export const ER_RADIUS = 25 * NM;
const CONTACT_HALF = 3.0; // units, 150 nm each side
/** Angle round the mitochondrion's long axis (0 = straight back, 90 deg = top edge at the cut plane). */
const ER_PHI = THREE.MathUtils.degToRad(78);

const toGltf = (v: THREE.Vector3) => new THREE.Vector3(v.x, v.z, -v.y);

/** Centre line of the ER tubule (glTF frame): along the top of the mitochondrion, ends turning away. */
export function erCurve(): THREE.CatmullRomCurve3 {
  const rc = RADIUS + MEMBRANE / 2 + ER_GAP + ER_RADIUS;
  const at = (x: number, extra: number) => toGltf(new THREE.Vector3(x, (rc + extra) * Math.cos(ER_PHI), (rc + extra) * Math.sin(ER_PHI)));
  return new THREE.CatmullRomCurve3([
    at(-CONTACT_HALF - 2.2, 1.6), at(-CONTACT_HALF - 0.8, 0.25), at(-CONTACT_HALF, 0),
    at(0, 0),
    at(CONTACT_HALF, 0), at(CONTACT_HALF + 0.8, 0.25), at(CONTACT_HALF + 2.2, 1.6),
  ], false, 'centripetal');
}

/** Points of the contact (glTF frame): on the ER membrane, on the outer membrane, and the matching inner boundary membrane. */
export function contactSites(n: number, rand: () => number = Math.random) {
  const out: { er: THREE.Vector3; omm: THREE.Vector3; ibm: THREE.Vector3; erCentre: THREE.Vector3 }[] = [];
  for (let i = 0; i < n; i++) {
    const x = (rand() * 2 - 1) * (CONTACT_HALF - 0.3);
    const phi = ER_PHI + (rand() * 2 - 1) * 0.04;
    const dir = new THREE.Vector3(0, Math.cos(phi), Math.sin(phi));
    const p = (r: number) => toGltf(new THREE.Vector3(x, 0, 0).addScaledVector(dir, r));
    out.push({
      erCentre: p(RADIUS + MEMBRANE / 2 + ER_GAP + ER_RADIUS),
      er: p(RADIUS + MEMBRANE / 2 + ER_GAP),
      omm: p(RADIUS + MEMBRANE / 2),
      ibm: p(IBM_RADIUS),
    });
  }
  return out;
}

export function Contacts({ isParent }: { isParent: boolean }) {
  const group = useRef<THREE.Group>(null);
  useFrame(() => {
    if (group.current) group.current.visible = !isParent || contextDetail.showNeighbours;
  });

  const parts = useMemo(() => {
    const micosMat = new THREE.MeshStandardMaterial({ color: '#ff8fc8', roughness: 0.5 });
    const ring: THREE.Matrix4[] = [];
    const bridges: THREE.Matrix4[] = [];
    const innerR = IBM_RADIUS - MEMBRANE / 2;
    const up = new THREE.Vector3(0, 1, 0);
    CRISTA_XS.forEach((x, i) => {
      const side = i % 2 === 0 ? 1 : -1;
      for (const y of JUNCTION_YS) {
        if (y < 0.3) continue; // that junction is on the half removed by the cut-away
        const d = new THREE.Vector3(0, y, -side * Math.sqrt(Math.max(innerR * innerR - y * y, 0))).normalize();
        // Ring of 8 Mic10-subcomplex blobs round the neck, just inside the boundary membrane.
        const neck = new THREE.Vector3(x, 0, 0).addScaledVector(d, IBM_RADIUS - 3 * NM);
        const u = new THREE.Vector3(1, 0, 0);
        const w = new THREE.Vector3().crossVectors(d, u).normalize();
        const rr = JUNCTION_BORE + MEMBRANE / 2;
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          const p = neck.clone().addScaledVector(u, rr * Math.cos(a)).addScaledVector(w, rr * Math.sin(a));
          ring.push(new THREE.Matrix4().compose(toGltf(p), new THREE.Quaternion(), new THREE.Vector3().setScalar(3 * NM)));
        }
        // Four Mic60 bridges across the intermembrane space to the outer membrane.
        const from = IBM_RADIUS + MEMBRANE / 2;
        const to = RADIUS - MEMBRANE / 2;
        for (let k = 0; k < 4; k++) {
          const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
          const base = new THREE.Vector3(x, 0, 0).addScaledVector(u, (rr + 6 * NM) * Math.cos(a)).addScaledVector(w, (rr + 6 * NM) * Math.sin(a));
          const mid = base.clone().addScaledVector(d, (from + to) / 2);
          const q = new THREE.Quaternion().setFromUnitVectors(up, toGltf(d).normalize());
          bridges.push(new THREE.Matrix4().compose(toGltf(mid), q, new THREE.Vector3(1.5 * NM, to - from + 2 * NM, 1.5 * NM)));
        }
      }
    });
    const inst = (geo: THREE.BufferGeometry, mats: THREE.Matrix4[], name: string) => {
      const m = new THREE.InstancedMesh(geo, micosMat, mats.length);
      mats.forEach((x, i) => m.setMatrixAt(i, x));
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
      m.name = name;
      return m;
    };

    // ER tubule with tethers.
    const curve = erCurve();
    const er = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 160, ER_RADIUS, 24, false),
      new THREE.MeshStandardMaterial({ color: '#4f86c6', roughness: 0.5, side: THREE.DoubleSide }),
    );
    er.name = 'ERTubule';
    const tethers = contactSites(36, (() => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })()).map((c) => {
      const dir = c.er.clone().sub(c.omm);
      const q = new THREE.Quaternion().setFromUnitVectors(up, dir.clone().normalize());
      return new THREE.Matrix4().compose(c.er.clone().add(c.omm).multiplyScalar(0.5), q, new THREE.Vector3(1.2 * NM, dir.length() + 4 * NM, 1.2 * NM));
    });
    const tetherMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 6), new THREE.MeshStandardMaterial({ color: '#cfe3ff', roughness: 0.5 }), tethers.length);
    tethers.forEach((x, i) => tetherMesh.setMatrixAt(i, x));
    tetherMesh.instanceMatrix.needsUpdate = true;
    tetherMesh.computeBoundingSphere();
    return [
      inst(new THREE.IcosahedronGeometry(1, 1), ring, 'MICOS-Mic10'),
      inst(new THREE.CylinderGeometry(1, 1, 1, 6), bridges, 'MICOS-Mic60'),
      er,
      tetherMesh,
    ];
  }, []);

  return (
    <group ref={group}>
      {parts.map((m) => <primitive key={m.name || m.uuid} object={m} />)}
    </group>
  );
}
