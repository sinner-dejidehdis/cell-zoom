// The insulin granule as drawn at the granule level (1 unit = 1 nm), shared by the scene and the zoom engine.
// The dense core is packed with insulin hexamers on the crystal lattice of PDB 1MSO (rhombohedral R3,
// a = 8.13 nm, c = 3.37 nm in the hexagonal setting). That packing is an assumption: cryo-EM of granules
// from mouse MIN6 cells found rhombohedral insulin microcrystals, a minority with a cell close to in-vitro
// zinc-insulin crystals (Asai et al. 2022, Open Biol, doi 10.1098/rsob.220322); no human granule lattice is known.
import * as THREE from 'three';
import { CELL_PARAMS } from '../content/levels';
import { getData } from './data';

/** Lipid bilayer thickness drawn for the granule membrane, nm (typical bilayer; not measured on granules). */
export const MEMBRANE_NM = 5;
/** Hexamers are drawn on the cut face only: those whose centres lie within this depth below it, nm. */
export const SLAB_NM = 3.4;
/** How the crystal sits in the granule. Real cores are oriented at random; this one is arbitrary. */
export const LATTICE_ROT = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.42, 0.31, 0.18));
/** Direction (granule frame) the camera looks from when it enters a granule: at an angle to the cut face,
 * so the cut face and the proteins standing out of the membrane are both in view. */
export const GRANULE_VIEW_DIR = new THREE.Vector3(0.5, 0.3, 0.8).normalize();

/**
 * Gap between a docked granule's membrane and the plasma membrane, nm: room for Munc18 holding syntaxin and
 * VAMP2 (the template complex, PDB 7UDB) between the two membranes. Illustrative: no measured value for
 * human beta cells was found. Set by tools/pdb/build_snare.py from the structures.
 */
export function dockGapNm(): number {
  return getData().snare.gap.docked / 10;
}

/** Radius (nm, around the contact point) inside which the fusion-site level draws the membranes itself. */
export const CONTACT_RADIUS_NM = 40;

export interface GranuleGeometry {
  /** Outer radius of the membrane, nm. */
  radius: number;
  /** Radius of the dense core, nm. */
  coreRadius: number;
  /** Centres of the hexamers drawn on the cut face (granule frame, nm). The cut is the plane z = 0; z > 0 is removed. */
  centers: THREE.Vector3[];
  /** Hexamers in the whole core, if it were all crystal at this lattice's density (our calculation). */
  coreHexamers: number;
}

const cache = new Map<number, GranuleGeometry>();

/** Geometry of a granule of the given diameter (um, as in the cell layout). */
export function granuleGeometry(diameterUm: number): GranuleGeometry {
  const key = Math.round(diameterUm * 1000);
  const hit = cache.get(key);
  if (hit) return hit;
  const radius = (diameterUm * 1000) / 2;
  const coreRadius = radius * CELL_PARAMS.granuleCore;
  const L = getData().hexamer.lattice;
  // Lattice vectors in nm, turned into the granule frame.
  const a = new THREE.Vector3(...L.a).multiplyScalar(0.1).applyQuaternion(LATTICE_ROT);
  const b = new THREE.Vector3(...L.b).multiplyScalar(0.1).applyQuaternion(LATTICE_ROT);
  const c = new THREE.Vector3(...L.c).multiplyScalar(0.1).applyQuaternion(LATTICE_ROT);
  const m = new THREE.Matrix3().set(a.x, b.x, c.x, a.y, b.y, c.y, a.z, b.z, c.z);
  const inv = m.clone().invert().elements; // column-major
  const row = (i: number) => Math.hypot(inv[i], inv[i + 3], inv[i + 6]);
  const R = coreRadius;
  const nu = Math.ceil(R * row(0)) + 1, nv = Math.ceil(R * row(1)) + 1, nw = Math.ceil(R * row(2)) + 1;
  const inner = R - 2.5; // a hexamer is ~5 nm across: keep it inside the core
  const centers: THREE.Vector3[] = [];
  const p = new THREE.Vector3();
  for (const t of L.centering) {
    for (let u = -nu; u <= nu; u++) for (let v = -nv; v <= nv; v++) for (let w = -nw; w <= nw; w++) {
      p.set(0, 0, 0).addScaledVector(a, u + t[0]).addScaledVector(b, v + t[1]).addScaledVector(c, w + t[2]);
      if (p.z > 0 || p.z <= -SLAB_NM || p.lengthSq() > inner * inner) continue;
      centers.push(p.clone());
    }
  }
  const cellVolume = Math.abs(a.dot(b.clone().cross(c))); // nm3, holds 3 hexamers (R-centred)
  const coreHexamers = Math.round(((4 / 3) * Math.PI * R ** 3 * 3) / cellVolume);
  const g = { radius, coreRadius, centers, coreHexamers };
  cache.set(key, g);
  return g;
}
