// Where each child level sits inside its parent, at true scale.
// An anchor's matrix maps the child's own coordinates into the parent's coordinates, so
//   parent-frame point = anchor.matrix * child-frame point.
// The camera crosses from one level to the next by applying this matrix (or its inverse) to itself,
// which is why the zoom can be continuous: nothing on screen moves at the moment of the switch.
import * as THREE from 'three';
import { CELL_PARAMS, LEVELS, type LevelId } from '../content/levels';
import { randomQuat, rng } from '../scenes/util';
import LAYOUT from '../content/cell-layout.json';
import { getData } from './data';
import { GRANULE_VIEW_DIR, LATTICE_ROT, dockGapNm, granuleGeometry } from './granule';

export interface Anchor {
  /** The level this anchor holds. */
  child: LevelId;
  /** Which instance in the parent. At the cell, mitochondria come first (0 ... MITO_COUNT - 1), then granules. */
  index: number;
  matrix: THREE.Matrix4;
  /** The child's view centre, in parent coordinates. */
  center: THREE.Vector3;
  /** Parent units per child unit. */
  scale: number;
}

// ---- Cell layout (1 unit = 1 um) ----
// The membrane, nucleus, ER, Golgi and cilium come from tools/blender/build_cell.py, which also writes
// where they are (cell-layout.json). Mitochondria and granules are placed here, inside the membrane and
// clear of those structures.
export const NUCLEUS = new THREE.Vector3(...(LAYOUT.nucleus.center as [number, number, number]));
const NUCLEUS_RADII = new THREE.Vector3(...(LAYOUT.nucleus.radii as [number, number, number]));
const PLANES = LAYOUT.planes.map((p) => ({ n: new THREE.Vector3(...(p.n as [number, number, number])), d: p.d }));
const EXCLUSIONS = LAYOUT.exclusions.map((e) => ({ c: new THREE.Vector3(...(e.c as [number, number, number])), r: e.r }));
/** Space kept free under the membrane (its rounded edges and relief). */
const MEMBRANE_MARGIN = 0.25;

function insideCell(p: THREE.Vector3, reach: number): boolean {
  return PLANES.every(({ n, d }) => n.dot(p) <= d - reach - MEMBRANE_MARGIN);
}
/** Distance from p to the nearest membrane face (positive inside), and that face's outward normal. */
export function membraneDistance(p: THREE.Vector3): { d: number; n: THREE.Vector3 } {
  let best = { d: Infinity, n: PLANES[0].n };
  for (const { n, d } of PLANES) {
    const gap = d - n.dot(p);
    if (gap < best.d) best = { d: gap, n };
  }
  return best;
}

function clearOfNucleus(p: THREE.Vector3, reach: number): boolean {
  const q = p.clone().sub(NUCLEUS);
  const m = 0.08 + reach; // the envelope and its pores stand a little proud of the ellipsoid
  return new THREE.Vector3(q.x / (NUCLEUS_RADII.x + m), q.y / (NUCLEUS_RADII.y + m), q.z / (NUCLEUS_RADII.z + m)).length() > 1;
}

/**
 * The mitochondrion model (tools/blender) is 20 x 8 model units. Every mitochondrion is drawn at the same
 * size, 1.0 x 0.4 um, so one model unit is 50 nm (LEVELS.mitochondrion.metersPerUnit) and the scale bar
 * and everything inside stay true. Real mitochondria vary in size; that variation is not modelled.
 */
export const MITO_MODEL_SCALE = 0.05; // cell units (um) per model unit
export const MITO_CAPSULE = { radius: 0.2, length: 0.6 }; // the model's outline in cell units, long axis along Y
/** Mitochondrion units per angstrom: 1e-10 m / 5e-8 m. */
export const ATP_IN_MITO = 2e-3;

export interface Placed {
  p: THREE.Vector3;
  q: THREE.Quaternion;
  /** Diameter for granules (um); 1 for mitochondria. */
  s: number;
}

/**
 * Random placement without overlaps: every body is a set of spheres (a mitochondrion is five along its
 * axis), checked against everything placed before it through a coarse grid.
 */
const GRID = 0.6;
const grid = new Map<string, { c: THREE.Vector3; r: number }[]>();
const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
function fits(spheres: { c: THREE.Vector3; r: number }[]): boolean {
  for (const s of spheres) {
    const gx = Math.floor(s.c.x / GRID), gy = Math.floor(s.c.y / GRID), gz = Math.floor(s.c.z / GRID);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      for (const o of grid.get(key(gx + dx, gy + dy, gz + dz)) ?? []) if (o.c.distanceTo(s.c) < o.r + s.r) return false;
    }
  }
  return true;
}
function occupy(spheres: { c: THREE.Vector3; r: number }[]) {
  for (const s of spheres) {
    const k = key(Math.floor(s.c.x / GRID), Math.floor(s.c.y / GRID), Math.floor(s.c.z / GRID));
    const list = grid.get(k) ?? [];
    list.push(s);
    grid.set(k, list);
  }
}

/** Whether a body of the given reach centred at p is inside the cell and clear of the nucleus, ER, Golgi and cilium. */
export function freeSpace(p: THREE.Vector3, reach: number): boolean {
  return insideCell(p, reach) && clearOfNucleus(p, reach) && !EXCLUSIONS.some((e) => e.c.distanceTo(p) < e.r + reach);
}

const BOUND = Math.max(...PLANES.map((p) => p.d));

function scatter(
  seed: number,
  count: number,
  size: (r: () => number) => number,
  reachOf: (s: number) => number,
  body: (p: THREE.Vector3, q: THREE.Quaternion, s: number) => { c: THREE.Vector3; r: number }[],
): Placed[] {
  const r = rng(seed);
  const out: Placed[] = [];
  const p = new THREE.Vector3();
  for (let tries = 0; out.length < count && tries < count * 300; tries++) {
    p.set((r() * 2 - 1) * BOUND, (r() * 2 - 1) * BOUND, (r() * 2 - 1) * BOUND);
    const s = size(r);
    const reach = reachOf(s);
    if (!insideCell(p, reach) || !clearOfNucleus(p, reach)) continue;
    if (EXCLUSIONS.some((e) => e.c.distanceTo(p) < e.r + reach)) continue;
    const q = randomQuat(r);
    const spheres = body(p.clone(), q, s);
    if (!fits(spheres)) continue;
    occupy(spheres);
    out.push({ p: p.clone(), q, s });
  }
  if (out.length < count) console.warn(`placed ${out.length} of ${count}`);
  return out;
}

/** Normal deviate (Box-Muller). */
function gauss(r: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}

// Rotation that maps the model's long axis (X) onto the capsule's long axis (Y).
export const MITO_TO_CAPSULE = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
const Y = new THREE.Vector3(0, 1, 0);

export const CELL_LAYOUT = (() => {
  const half = MITO_CAPSULE.length / 2;
  const mitos = scatter(7, CELL_PARAMS.mitochondria, () => 1, () => half + MITO_CAPSULE.radius, (p, q) =>
    [-1, -0.5, 0, 0.5, 1].map((t) => ({ c: new THREE.Vector3(0, t * half, 0).applyQuaternion(q).add(p), r: MITO_CAPSULE.radius })),
  );
  const { mean, sd, min, max } = CELL_PARAMS.granuleDiameter;
  const granules = scatter(
    11,
    CELL_PARAMS.granules,
    (r) => THREE.MathUtils.clamp(mean + sd * gauss(r), min, max),
    (s) => s / 2,
    (p, _q, s) => [{ c: p, r: s / 2 }],
  );
  // Lysosomes: 0.25-0.5 um, count illustrative (no human beta-cell count found).
  const lysosomes = scatter(13, 40, (r) => 0.25 + 0.25 * r(), (s) => s / 2, (p, _q, s) => [{ c: p, r: s / 2 }]);
  return { mitos, granules, lysosomes };
})();

export const MITO_COUNT = CELL_LAYOUT.mitos.length;

/**
 * Granule state shared by CellScene (which moves and releases granules) and the zoom engine (which picks them):
 * how many are drawn (the interface can thin them to a tenth), each one's jitter around its home position (um),
 * and which have been released.
 */
export const GRANULES = {
  count: CELL_LAYOUT.granules.length,
  offset: new Float32Array(CELL_LAYOUT.granules.length * 3),
  gone: new Uint8Array(CELL_LAYOUT.granules.length),
  /** Docked at the plasma membrane (see dockGranules); docked granules hold still. */
  docked: new Uint8Array(CELL_LAYOUT.granules.length),
  /** For a docked granule: the membrane's outward normal at the contact. */
  dockNormal: new Float32Array(CELL_LAYOUT.granules.length * 3),
};

/**
 * Docked granules per um2 of plasma membrane: 0.6, the density Gandasi et al. 2017 (J Clin Invest 127:2353,
 * doi 10.1172/JCI88491) assume for INS-1 cells (a rat beta-cell line) from TIRF imaging. No human value was found.
 */
export const DOCKED_PER_UM2 = 0.6;
export const DOCKING = { area: 0, count: 0 };

/**
 * Move the granules nearest the plasma membrane onto it until the docked density is reached. The membrane is
 * the drawn one (cell.glb, with its relief), found by casting a ray outwards from each granule. A granule is
 * docked only where it fits (no other granule, mitochondrion, ER or Golgi in the way). Runs once, after loading.
 */
export function dockGranules(): void {
  if (DOCKING.count) return;
  let membrane: THREE.Mesh | null = null;
  const root = getData().cell;
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && !Array.isArray(m.material) && (m.material as THREE.Material).name === 'membrane') membrane = m;
  });
  if (!membrane) return;
  const mesh = membrane as THREE.Mesh;
  // Membrane area, um2.
  const g = mesh.geometry;
  const pos = g.getAttribute('position');
  const idx = g.getIndex();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let area = 0;
  const tri = idx ? idx.count / 3 : pos.count / 3;
  for (let t = 0; t < tri; t++) {
    const [i, j, k] = idx ? [idx.getX(t * 3), idx.getX(t * 3 + 1), idx.getX(t * 3 + 2)] : [t * 3, t * 3 + 1, t * 3 + 2];
    a.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(pos, j).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(pos, k).applyMatrix4(mesh.matrixWorld);
    area += b.sub(a).cross(c.sub(a)).length() / 2;
  }
  DOCKING.area = area;
  const want = Math.round(DOCKED_PER_UM2 * area);
  const gs = CELL_LAYOUT.granules;
  const order = gs.map((x, i) => ({ i, d: membraneDistance(x.p).d - x.s / 2 })).sort((p, q) => p.d - q.d).map((x) => x.i);
  const ray = new THREE.Raycaster();
  const gap = (dockGapNm() + 2.5) * 1e-3; // to the membrane's mid-plane, um
  const mitoSpheres = CELL_LAYOUT.mitos.flatMap((m) =>
    [-1, -0.5, 0, 0.5, 1].map((t) => ({ c: new THREE.Vector3(0, (t * MITO_CAPSULE.length) / 2, 0).applyQuaternion(m.q).add(m.p), r: MITO_CAPSULE.radius })),
  );
  const nrm = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  let count = 0;
  for (const i of order) {
    if (count >= want) break;
    const gr = gs[i];
    const { n } = membraneDistance(gr.p);
    ray.set(gr.p, n);
    const hit = ray.intersectObject(mesh, false)[0];
    if (!hit || !hit.face) continue;
    const fn = hit.face.normal.clone().applyMatrix3(nrm).normalize();
    if (fn.dot(n) < 0) fn.negate();
    if (fn.dot(n) < 0.7) continue; // a steep fold of the relief: skip
    const p = hit.point.clone().addScaledVector(fn, -(gr.s / 2 + gap));
    const r = gr.s / 2;
    if (EXCLUSIONS.some((e) => e.c.distanceTo(p) < e.r + r)) continue;
    if (mitoSpheres.some((m) => m.c.distanceTo(p) < m.r + r)) continue;
    if (!clearOfNucleus(p, r)) continue;
    let clash = false;
    for (let j = 0; j < gs.length && !clash; j++) if (j !== i && gs[j].p.distanceTo(p) < (gs[j].s + gr.s) / 2) clash = true;
    if (clash) continue;
    gr.p.copy(p);
    GRANULES.docked[i] = 1;
    GRANULES.dockNormal.set([fn.x, fn.y, fn.z], i * 3);
    count++;
  }
  DOCKING.count = count;
}

/** Free ribosomes (~25 nm). Only a sample is drawn: the real number is far larger. */
export const RIBOSOMES = (() => {
  const r = rng(17);
  const out: number[] = [];
  const p = new THREE.Vector3();
  while (out.length < 60000 * 3) {
    p.set((r() * 2 - 1) * BOUND, (r() * 2 - 1) * BOUND, (r() * 2 - 1) * BOUND);
    if (insideCell(p, 0.05) && clearOfNucleus(p, 0.02)) out.push(p.x, p.y, p.z);
  }
  return new Float32Array(out);
})();

/** Cortical actin: short filaments in a thin layer under the membrane. Illustrative. */
export const ACTIN = (() => {
  const r = rng(19);
  const out: number[] = [];
  const p = new THREE.Vector3();
  const t = new THREE.Vector3();
  while (out.length < 2500 * 6) {
    p.set((r() * 2 - 1) * BOUND, (r() * 2 - 1) * BOUND, (r() * 2 - 1) * BOUND);
    if (!insideCell(p, 0.0)) continue;
    const face = PLANES.find(({ n, d }) => n.dot(p) > d - MEMBRANE_MARGIN - 0.25);
    if (!face) continue;
    t.set(r() - 0.5, r() - 0.5, r() - 0.5).projectOnPlane(face.n).normalize().multiplyScalar(0.15 + 0.3 * r());
    out.push(p.x - t.x, p.y - t.y, p.z - t.z, p.x + t.x, p.y + t.y, p.z + t.z);
  }
  return new Float32Array(out);
})();

/**
 * The default cut: a plane facing the home view, a little in front of the nucleus centre, so the
 * nucleus is cut through. Points with dot(CUT.normal, p) > CUT.offset are removed.
 */
const CUT_NORMAL = new THREE.Vector3(0.25, 0.1, 1).normalize();
export const CUT = { normal: CUT_NORMAL, offset: CUT_NORMAL.dot(NUCLEUS) + 0.3 };

/** The cut face: where the cut plane meets the cell (a convex polygon), in cell coordinates. */
export const CUT_FACE: THREE.Vector3[] = (() => {
  const n = CUT.normal;
  const u = new THREE.Vector3(0, 1, 0).cross(n).normalize();
  const v = n.clone().cross(u);
  const o = n.clone().multiplyScalar(CUT.offset);
  let poly = [[-20, -20], [20, -20], [20, 20], [-20, 20]].map(([a, b]) => o.clone().addScaledVector(u, a).addScaledVector(v, b));
  for (const { n: pn, d } of PLANES) {
    const lim = d - 0.3; // inside the rounded edges
    const next: THREE.Vector3[] = [];
    poly.forEach((a, i) => {
      const b = poly[(i + 1) % poly.length];
      const da = pn.dot(a) - lim, db = pn.dot(b) - lim;
      if (da <= 0) next.push(a);
      if (da * db < 0) next.push(a.clone().lerp(b, da / (da - db)));
    });
    poly = next;
  }
  return poly;
})();

/** Total granule volume as a share of the cell, for the panel text. */
export const GRANULE_VOLUME_SHARE =
  CELL_LAYOUT.granules.reduce((sum, g) => sum + (Math.PI / 6) * g.s ** 3, 0) / CELL_PARAMS.cellVolume;

/** Index of the fusion site among a granule's anchors (after the hexamers). `self` is the granule's index in the cell. */
export function contactIndex(self: number | null | undefined): number {
  return granuleGeometry(granuleDiameter(self)).centers.length;
}

/** Whether the granule with cell index `self` is docked at the plasma membrane. */
export function isDocked(self: number | null | undefined): boolean {
  return self != null && self >= MITO_COUNT && GRANULES.docked[self - MITO_COUNT] === 1;
}

/** The fusion site under a docked granule, granule frame (nm): on the plasma membrane's cytosolic surface. */
export function contactPoint(self: number | null | undefined): THREE.Vector3 {
  return new THREE.Vector3(0, -(granuleDiameter(self) * 1000) / 2 - dockGapNm(), 0);
}

/** The kind of child that instance `index` of `level` holds. `self`: the level's own index in its parent. */
export function childAt(level: LevelId, index: number, self?: number | null): LevelId | null {
  switch (level) {
    case 'cell':
      return index < MITO_COUNT ? 'mitochondrion' : 'granule';
    case 'mitochondrion':
      return 'atp-synthase';
    case 'atp-synthase':
      return 'catalytic-site';
    case 'granule':
      return index < contactIndex(self) ? 'insulin-hexamer' : 'snare-complex';
    default:
      return null;
  }
}

/** Whether child `index` can be picked now (a granule may be released, or hidden by the thinning option;
 * only a docked granule has a fusion site). */
export function anchorAvailable(level: LevelId, index: number, self?: number | null): boolean {
  if (level === 'granule') return index < contactIndex(self) || isDocked(self);
  if (level !== 'cell' || index < MITO_COUNT) return true;
  const g = index - MITO_COUNT;
  return g < GRANULES.count && !GRANULES.gone[g];
}

/** How close the orbit target must come to child `index` to focus it, in `level` units. */
export function anchorRadius(level: LevelId, index: number, self?: number | null): number {
  if (level === 'cell') return index < MITO_COUNT ? 0.6 : CELL_LAYOUT.granules[index - MITO_COUNT].s / 2 + 0.1;
  if (level === 'granule' && index >= contactIndex(self)) return 14;
  return LEVELS[level].zoom.focusRadius ?? 0;
}

/** Diameter (um) of the granule a granule-level scene shows. */
export function granuleDiameter(self: number | null | undefined): number {
  const g = self != null ? CELL_LAYOUT.granules[self - MITO_COUNT] : undefined;
  return g ? g.s : CELL_PARAMS.granuleDiameter.mean;
}

/**
 * Child view centres of a level's anchors, in that level's coordinates (for picking and focusing).
 * `self` is the index of the level's own instance in its parent; only the granule needs it (its size).
 */
const centerCache = new Map<string, THREE.Vector3[]>();
const contactCenters = new Map<number, THREE.Vector3[]>();
export function anchorCenters(level: LevelId, self?: number | null): THREE.Vector3[] {
  if (level === 'granule') {
    // The hexamers on the cut face, then the fusion site (its view centre), which only docked granules use.
    const key = self ?? -1;
    let out = contactCenters.get(key);
    if (!out) {
      const site = new THREE.Vector3(...LEVELS['snare-complex'].viewCenter).multiplyScalar(0.1).add(contactPoint(self));
      out = [...granuleGeometry(granuleDiameter(self)).centers, site];
      contactCenters.set(key, out);
    }
    return out;
  }
  const hit = centerCache.get(level);
  if (hit) return hit;
  let out: THREE.Vector3[] = [];
  // Live references: mitochondria and granules move (CellScene), and picking follows them.
  if (level === 'cell') out = [...CELL_LAYOUT.mitos.map((m) => m.p), ...CELL_LAYOUT.granules.map((g) => g.p)];
  else if (level === 'mitochondrion' || level === 'atp-synthase') {
    out = Array.from({ length: anchorCount(level) }, (_, i) => makeAnchor(level, i, new THREE.Vector3(0, 0, 1)).center);
  }
  centerCache.set(level, out);
  return out;
}

export function anchorCount(level: LevelId, self?: number | null): number {
  if (level === 'cell') return MITO_COUNT + CELL_LAYOUT.granules.length;
  if (level === 'mitochondrion') return getData().mitoSites.length;
  if (level === 'atp-synthase') return 1;
  if (level === 'granule') return anchorCenters(level, self).length;
  return 0;
}

/**
 * Build the anchor for child `index` of `level`. `camera` (in the level's coordinates) is used for the
 * mitochondrion and the granule: each is turned so that its cut-open side faces the viewer. That turn is
 * invisible on their low-detail versions, which are round about the turning axis.
 */
export function makeAnchor(level: LevelId, index: number, camera: THREE.Vector3, self?: number | null): Anchor {
  const child = childAt(level, index, self);
  if (!child) throw new Error(`${level} has no child`);
  const matrix = new THREE.Matrix4();
  if (level === 'cell' && child === 'mitochondrion') {
    const m = CELL_LAYOUT.mitos[index];
    const local = camera.clone().sub(m.p).applyQuaternion(m.q.clone().invert());
    const spin = new THREE.Quaternion().setFromAxisAngle(Y, Math.atan2(local.x, local.z));
    const q = m.q.clone().multiply(spin).multiply(MITO_TO_CAPSULE);
    const s = MITO_MODEL_SCALE;
    matrix.compose(m.p, q, new THREE.Vector3(s, s, s));
  } else if (level === 'cell') {
    // A granule: fold its current jitter into its home position, so the detailed granule lands where the
    // small one is drawn (CellScene holds a focused granule still). It turns so the camera sees its cut face
    // (+z) at an angle (GRANULE_VIEW_DIR).
    const gi = index - MITO_COUNT;
    const g = CELL_LAYOUT.granules[gi];
    const o = GRANULES.offset;
    g.p.x += o[gi * 3];
    g.p.y += o[gi * 3 + 1];
    g.p.z += o[gi * 3 + 2];
    o[gi * 3] = o[gi * 3 + 1] = o[gi * 3 + 2] = 0;
    const dir = camera.clone().sub(g.p);
    let q = dir.lengthSq() > 0 ? new THREE.Quaternion().setFromUnitVectors(GRANULE_VIEW_DIR, dir.normalize()) : new THREE.Quaternion();
    if (GRANULES.docked[gi]) {
      // Docked: the granule's -y points at the membrane, so its fusion site is straight below it; then it
      // turns about that axis so the cut face looks towards the camera as far as it can.
      const n = new THREE.Vector3().fromArray(GRANULES.dockNormal, gi * 3);
      q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), n);
      const v = GRANULE_VIEW_DIR.clone().applyQuaternion(q).projectOnPlane(n);
      const d = dir.clone().projectOnPlane(n);
      if (v.lengthSq() > 1e-9 && d.lengthSq() > 1e-9) {
        v.normalize();
        d.normalize();
        const angle = Math.atan2(v.clone().cross(d).dot(n), v.dot(d));
        q.premultiply(new THREE.Quaternion().setFromAxisAngle(n, angle));
      }
    }
    matrix.compose(g.p, q, new THREE.Vector3(1e-3, 1e-3, 1e-3));
  } else if (level === 'mitochondrion') {
    const site = getData().mitoSites[index];
    const n = new THREE.Vector3(...site.normal).normalize();
    // The site point sits just off the crista surface; the c-ring centre is in the membrane, about 2 nm in.
    const p = new THREE.Vector3(...site.position).addScaledVector(n, -20 * ATP_IN_MITO);
    matrix.compose(p, new THREE.Quaternion().setFromUnitVectors(Y, n), new THREE.Vector3(ATP_IN_MITO, ATP_IN_MITO, ATP_IN_MITO));
  } else if (level === 'atp-synthase') {
    const s = getData().atp;
    const site = new THREE.Vector3(...s.meta.site.position).sub(s.axisOrigin).applyQuaternion(s.align);
    matrix.makeTranslation(site.x, site.y, site.z);
  } else if (level === 'granule' && child === 'snare-complex') {
    // The fusion site: angstrom inside nm, y along the membrane normal, z out of the cut face.
    matrix.compose(contactPoint(self), new THREE.Quaternion(), new THREE.Vector3(0.1, 0.1, 0.1));
  } else if (level === 'granule') {
    // A hexamer of the core's crystal: angstrom inside nm, turned with the lattice.
    const c = anchorCenters('granule', self)[index];
    matrix.compose(c, LATTICE_ROT, new THREE.Vector3(0.1, 0.1, 0.1));
  }
  const center = new THREE.Vector3(...LEVELS[child].viewCenter).applyMatrix4(matrix);
  const scale = new THREE.Vector3().setFromMatrixColumn(matrix, 0).length();
  return { child, index, matrix, center, scale };
}

export const HOME_DIR = new THREE.Vector3(0.35, 0.25, 1).normalize();
/** A direction out of the granule's cut face, in the hexamer's own frame. */
const HEX_VIEW_DIR = new THREE.Vector3(0.3, 0.2, 1).normalize().applyQuaternion(LATTICE_ROT.clone().invert());

export function homeCamera(level: LevelId): THREE.Vector3 {
  const L = LEVELS[level];
  // In the granule and the hexamer, look from outside the granule's cut face, not from inside the core.
  const dir =
    level === 'granule' ? GRANULE_VIEW_DIR
    : level === 'insulin-hexamer' ? HEX_VIEW_DIR
    : HOME_DIR;
  return new THREE.Vector3(...L.viewCenter).addScaledVector(dir, L.homeDistance);
}

/** Whether child `index` of `level` can lead on to level `goal` (only docked granules have a fusion site). */
export function leadsTo(level: LevelId, index: number, goal: LevelId): boolean {
  if (level === 'cell' && goal === 'snare-complex') return index >= MITO_COUNT && GRANULES.docked[index - MITO_COUNT] === 1;
  return true;
}

/** The child instance of kind `child` used when a level is opened directly from a link (on the way to `goal`). */
export function defaultAnchor(level: LevelId, child: LevelId, self?: number | null, goal: LevelId = child): Anchor {
  const cam = homeCamera(level);
  const centers = anchorCenters(level, self);
  // The instance nearest to the spot the home view looks at, so the link opens somewhere sensible.
  const aim = new THREE.Vector3(...LEVELS[level].viewCenter);
  if (level === 'mitochondrion') aim.set(0, 0.5, -1); // a crista rim near the middle of the cut face
  if (level === 'cell' && child === 'granule') {
    // Just behind the middle of the cut face, so the granule is in the open.
    aim.set(0, 0, 0);
    CUT_FACE.forEach((v) => aim.add(v));
    aim.divideScalar(CUT_FACE.length).addScaledVector(CUT.normal, -0.6);
  }
  if (level === 'cell' && goal === 'snare-complex') {
    // A docked granule just behind the cut, so the fusion site is in the open: nearest the cut face's middle.
    aim.addScaledVector(CUT.normal, 0.3);
  }
  let best = -1;
  centers.forEach((c, i) => {
    if (childAt(level, i, self) !== child || !anchorAvailable(level, i, self) || !leadsTo(level, i, goal)) return;
    if (level === 'cell' && child === 'granule' && CUT.normal.dot(c) > CUT.offset - 0.2) return; // cut away
    if (best < 0 || c.distanceTo(aim) < centers[best].distanceTo(aim)) best = i;
  });
  return makeAnchor(level, Math.max(0, best), cam, self);
}
