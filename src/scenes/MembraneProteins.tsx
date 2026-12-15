// Transport proteins of the mitochondrial membranes, at true size, from their structures
// (tools/pdb/build_membrane_proteins.py):
//   VDAC (PDB 2JK4, human) in the outer membrane: lets ATP, ADP and other small metabolites through.
//   ANT  (PDB 1OKC, bovine) in the inner membrane: swaps one ADP coming in for one ATP going out.
//   MCU  (PDB 6WDN, human, with EMRE, MICU1 and MICU2) in the inner boundary membrane: Ca2+ channel.
// Placement is generated here, in the mitochondrion model's glTF frame (Blender (x, y, z) -> (x, z, -y)),
// only on the half kept by the cut-away (Blender y >= 0).
import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { ATP_IN_MITO } from '../engine/anchors';
import { getData, type MembraneProtein } from '../engine/data';
import { contextDetail } from '../engine/pocket';
import { CRISTA_AXES, CRISTA_OFFSET, CRISTA_T, CRISTA_XS, IBM_RADIUS, MEMBRANE, NM, WALL_GAP, mulberry32 } from './Respirasomes';

const RADIUS = 4.0; // outer membrane, centre of the bilayer
const HALF_LENGTH = 6.0;
const Y = new THREE.Vector3(0, 1, 0);

/** VDAC covers about this fraction of the outer membrane here. AFM of yeast outer membranes found
 * domains with ~20 % and domains with ~80 % VDAC (Goncalves et al. 2007); we take the lower value. */
export const VDAC_COVERAGE = 0.2;
/** Illustrative counts: no numbers per mitochondrion were found for human beta cells. */
export const ANT_COUNT = 400;
export const MCU_COUNT = 40;

export const PROTEIN_COLOR: Record<string, string> = {
  VDAC1: '#e8c07a',
  AAC1: '#7d5440',
  'MCU-EMRE': '#3fa7d6',
  'MICU1-MICU2': '#86d0ee',
};

export interface Transporters {
  vdac: THREE.Matrix4[];
  ant: THREE.Matrix4[];
  mcu: THREE.Matrix4[];
}

const toGltf = (x: number, yb: number, zb: number) => new THREE.Vector3(x, zb, -yb);

/** A spatial hash for "is anything closer than d" tests over thousands of points. */
class Hash {
  private cells = new Map<string, THREE.Vector3[]>();
  constructor(private size: number) {}
  private key(x: number, y: number, z: number) {
    return `${Math.floor(x / this.size)},${Math.floor(y / this.size)},${Math.floor(z / this.size)}`;
  }
  add(p: THREE.Vector3) {
    const k = this.key(p.x, p.y, p.z);
    (this.cells.get(k) ?? this.cells.set(k, []).get(k)!).push(p);
  }
  near(p: THREE.Vector3, d: number) {
    const s = this.size;
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (let k = -1; k <= 1; k++)
          for (const q of this.cells.get(this.key(p.x + i * s, p.y + j * s, p.z + k * s)) ?? [])
            if (q.distanceTo(p) < d) return true;
    return false;
  }
}

/** Uniform random point on a capsule (axis along Blender x) of radius r, with its outward normal, in Blender coordinates. */
function capsulePoint(rand: () => number, r: number): { p: THREE.Vector3; n: THREE.Vector3 } {
  const cyl = 2 * Math.PI * r * 2 * HALF_LENGTH;
  const caps = 4 * Math.PI * r * r;
  if (rand() * (cyl + caps) < cyl) {
    const th = rand() * Math.PI * 2;
    const n = new THREE.Vector3(0, Math.cos(th), Math.sin(th));
    return { p: new THREE.Vector3((rand() * 2 - 1) * HALF_LENGTH, 0, 0).addScaledVector(n, r), n };
  }
  const n = new THREE.Vector3(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1);
  while (n.lengthSq() > 1 || n.lengthSq() < 1e-4) n.set(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1);
  n.normalize();
  return { p: new THREE.Vector3(Math.sign(n.x) * HALF_LENGTH, 0, 0).addScaledVector(n, r), n };
}

function compose(pos: THREE.Vector3, normal: THREE.Vector3, spin: number) {
  const q = new THREE.Quaternion().setFromUnitVectors(Y, normal).multiply(new THREE.Quaternion().setFromAxisAngle(Y, spin));
  return new THREE.Matrix4().compose(pos, q, new THREE.Vector3().setScalar(ATP_IN_MITO));
}

/** `occupied`: centres (glTF frame) and radii of things already on the crista faces (the supercomplexes). */
export function placeTransporters(p: Record<MembraneProtein['name'], MembraneProtein>, occupied: { c: THREE.Vector3; r: number }[]): Transporters {
  const rand = mulberry32(11);
  const out: Transporters = { vdac: [], ant: [], mcu: [] };

  // VDAC on the outer membrane.
  {
    const r = p.VDAC.footprintRadius * ATP_IN_MITO;
    const area = Math.PI * RADIUS * 2 * HALF_LENGTH + 2 * Math.PI * RADIUS * RADIUS; // the kept half
    const target = Math.round((VDAC_COVERAGE * area) / (Math.PI * r * r));
    const hash = new Hash(2 * r);
    for (let k = 0; k < target * 6 && out.vdac.length < target; k++) {
      const { p: pb, n } = capsulePoint(rand, RADIUS);
      if (pb.y < r) continue;
      const pos = toGltf(pb.x, pb.y, pb.z);
      if (hash.near(pos, 2 * r)) continue;
      hash.add(pos);
      // y of the VDAC frame points into the mitochondrion (its sidedness is not drawn as known).
      out.vdac.push(compose(pos, toGltf(-n.x, -n.y, -n.z), rand() * Math.PI * 2));
    }
  }

  // MCU on the inner boundary membrane, between the crista junctions.
  {
    const r = p.MCU.footprintRadius * ATP_IN_MITO;
    const hash = new Hash(4 * r);
    for (let k = 0; k < 5000 && out.mcu.length < MCU_COUNT; k++) {
      const { p: pb, n } = capsulePoint(rand, IBM_RADIUS);
      if (pb.y < 3 * r) continue;
      if (CRISTA_XS.some((x) => Math.abs(pb.x - x) < 0.5)) continue;
      const pos = toGltf(pb.x, pb.y, pb.z);
      if (hash.near(pos, 4 * r)) continue;
      hash.add(pos);
      out.mcu.push(compose(pos, toGltf(-n.x, -n.y, -n.z), rand() * Math.PI * 2));
    }
  }

  // ANT on the flat faces of the cristae, between the supercomplexes.
  {
    const r = p.ANT.footprintRadius * ATP_IN_MITO;
    const occR = Math.max(...occupied.map((o) => o.r), 0);
    const hash = new Hash(occR + r);
    for (const o of occupied) hash.add(o.c);
    const mine = new Hash(4 * r);
    const innerR = IBM_RADIUS - MEMBRANE / 2;
    const [ay, az] = CRISTA_AXES;
    const margin = 27 * NM;
    const cy = ay - CRISTA_T - margin;
    const cz = az - CRISTA_T - margin;
    for (let k = 0; k < 40000 && out.ant.length < ANT_COUNT; k++) {
      const i = Math.floor(rand() * CRISTA_XS.length);
      const side = i % 2 === 0 ? 1 : -1;
      const zc = -side * CRISTA_OFFSET;
      const face = rand() < 0.5 ? -1 : 1;
      const yb = rand() * cy;
      const zb = zc + (rand() * 2 - 1) * cz;
      if (yb < 2 * r || (yb / cy) ** 2 + ((zb - zc) / cz) ** 2 > 1) continue;
      if (Math.hypot(yb, zb) > innerR - WALL_GAP - 2 * r) continue;
      const pos = toGltf(CRISTA_XS[i] + face * (CRISTA_T - MEMBRANE / 2), yb, zb);
      if (hash.near(pos, occR + r) || mine.near(pos, 3 * r)) continue;
      mine.add(pos);
      out.ant.push(compose(pos, new THREE.Vector3(face, 0, 0), rand() * Math.PI * 2));
    }
  }
  return out;
}

export function MembraneProteins({ transporters, isParent }: { transporters: Transporters; isParent: boolean }) {
  const { membraneProteins: P } = getData();
  const group = useRef<THREE.Group>(null);
  useFrame(() => {
    if (group.current) group.current.visible = !isParent || contextDetail.showNeighbours;
  });
  const meshes = useMemo(() => {
    const list: [MembraneProtein, THREE.Matrix4[]][] = [[P.VDAC, transporters.vdac], [P.ANT, transporters.ant], [P.MCU, transporters.mcu]];
    return list.flatMap(([prot, mats]) => prot.parts.map((part) => {
      const mesh = new THREE.InstancedMesh(part.geometry, new THREE.MeshStandardMaterial({ color: PROTEIN_COLOR[part.name] ?? '#cccccc', roughness: 0.6 }), mats.length);
      mats.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.name = `${prot.name}:${part.name}`;
      // Thousands of VDACs: leave them out of picking, the outer membrane under them is hit instead.
      if (prot.name === 'VDAC') mesh.userData.noPivot = true;
      return mesh;
    }));
  }, [P, transporters]);
  return (
    <group ref={group}>
      {meshes.map((m) => <primitive key={m.name} object={m} />)}
    </group>
  );
}
