// Everything the levels need is loaded once, up front, so that zooming never waits on the network.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { asset } from '../scenes/util';

export interface MitoSite {
  crista: number;
  position: [number, number, number];
  normal: [number, number, number];
}

export interface AtpMeta {
  pdbId: string;
  atomCount: number;
  elements: string[];
  chains: { id: string; subunit: string }[];
  groups: Record<'stator' | 'rotor' | 'inhibitor' | 'ligand', number>;
  site: { chain: string; position: [number, number, number] };
  axis: { origin: [number, number, number]; direction: [number, number, number] };
}

export interface Structure {
  meta: AtpMeta;
  pos: Float32Array;
  element: Uint8Array;
  chain: Uint8Array;
  group: Uint8Array;
  /** Rotation that stands the enzyme up: rotation axis -> +Y. */
  align: THREE.Quaternion;
  /** c-ring centre (on the rotation axis, in the membrane), in the file's coordinates. */
  axisOrigin: THREE.Vector3;
  axisDir: THREE.Vector3;
}

export interface SiteAtom {
  el: string;
  name: string;
  resn: string;
  resi: string;
  chain: string;
  ligand: boolean;
  xyz: [number, number, number];
}

export interface SiteData {
  pdbId: string;
  atoms: SiteAtom[];
  bonds: [number, number][];
}

export interface Cofactor {
  chain: string;
  type: string;
  complex: 'I' | 'III' | 'IV';
  xyz: [number, number, number];
}

/** Respiratory supercomplex I + III2 + IV (PDB 5XTH): one low-resolution surface per complex, in angstrom,
 * y = membrane normal towards the matrix, origin on the membrane mid-plane. */
export interface Respirasome {
  parts: { complex: 'I' | 'III' | 'IV'; geometry: THREE.BufferGeometry }[];
  cofactors: Cofactor[];
  bounds: { min: [number, number, number]; max: [number, number, number] };
  /** One electron's route, FMN of complex I to the heme a3-CuB centre of complex IV. */
  electronPath: { label: string; xyz: [number, number, number] }[];
  /** In-plane (x, z) positions where protons cross the membrane or are released, per complex. */
  protonSites: Record<'I' | 'III' | 'IV', [number, number][]>;
}

interface RespirasomeMeta {
  parts: { complex: 'I' | 'III' | 'IV'; vertexOffset: number; vertexCount: number; indexOffset: number; indexCount: number }[];
  cofactors: Cofactor[];
  bounds: Respirasome['bounds'];
  electronPath: Respirasome['electronPath'];
  protonSites: Respirasome['protonSites'];
}

async function loadRespirasome(): Promise<Respirasome> {
  const [meta, bin] = await Promise.all([
    fetch(asset('data/respirasome.json')).then((r) => r.json() as Promise<RespirasomeMeta>),
    fetch(asset('data/respirasome.bin')).then((r) => r.arrayBuffer()),
  ]);
  const parts = meta.parts.map((p) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bin, p.vertexOffset, p.vertexCount * 3), 3));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(bin, p.indexOffset, p.indexCount), 1));
    g.computeVertexNormals();
    return { complex: p.complex, geometry: g };
  });
  return { parts, cofactors: meta.cofactors, bounds: meta.bounds, electronPath: meta.electronPath, protonSites: meta.protonSites };
}

/** Transport proteins of the mitochondrial membranes (VDAC, MCU, ANT), each in its own membrane frame. */
export interface MembraneProtein {
  name: 'VDAC' | 'MCU' | 'ANT';
  pdbId: string;
  parts: { name: string; geometry: THREE.BufferGeometry }[];
  /** Radius of the part inside the membrane, angstrom. */
  footprintRadius: number;
}

async function loadMembraneProteins(): Promise<Record<MembraneProtein['name'], MembraneProtein>> {
  type Meta = { proteins: { name: MembraneProtein['name']; pdbId: string; footprintRadius: number; parts: { name: string; vertexOffset: number; vertexCount: number; indexOffset: number; indexCount: number }[] }[] };
  const [meta, bin] = await Promise.all([
    fetch(asset('data/membrane-proteins.json')).then((r) => r.json() as Promise<Meta>),
    fetch(asset('data/membrane-proteins.bin')).then((r) => r.arrayBuffer()),
  ]);
  const out = {} as Record<MembraneProtein['name'], MembraneProtein>;
  for (const p of meta.proteins) {
    out[p.name] = {
      name: p.name,
      pdbId: p.pdbId,
      footprintRadius: p.footprintRadius,
      parts: p.parts.map((q) => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bin, q.vertexOffset, q.vertexCount * 3), 3));
        g.setIndex(new THREE.BufferAttribute(new Uint32Array(bin, q.indexOffset, q.indexCount), 1));
        g.computeVertexNormals();
        return { name: q.name, geometry: g };
      }),
    };
  }
  return out;
}

/** Insulin hexamer, PDB 1MSO (T6 human insulin, two Zn2+), every heavy atom; angstrom, 3-fold axis along z. */
export interface HexamerData {
  pdbId: string;
  atoms: { el: string[]; name: string[]; resn: string[]; resi: number[]; ab: string; mono: number[]; pos: number[] };
  bonds: [number, number][];
  disulfides: [number, number][];
  zinc: { xyz: [number, number, number]; his: { atom: number; d: number }[]; waters: { xyz: [number, number, number]; d: number }[] }[];
  lattice: { a: [number, number, number]; b: [number, number, number]; c: [number, number, number]; centering: [number, number, number][] };
  dimerHbonds: { i: number; j: number; d: number }[];
  hexamerHbonds: { i: number; j: number; d: number }[];
  dimerContacts: [number, number][];
  hexamerContacts: [number, number][];
}

/** Low-resolution surfaces for the granule level: the insulin hexamer, ZnT8 and V-ATPase (angstrom;
 * membrane proteins with y = membrane normal towards the cytosol, origin on the mid-plane). */
export interface GranuleProtein {
  name: 'hexamer' | 'ZnT8' | 'V-ATPase';
  pdbId: string;
  parts: { name: string; geometry: THREE.BufferGeometry }[];
  footprintRadius?: number;
  bounds: { min: [number, number, number]; max: [number, number, number] };
}

async function loadSurfaces<T extends string>(path: string): Promise<Record<T, { name: T; pdbId: string; footprintRadius?: number; bounds: GranuleProtein['bounds']; parts: { name: string; geometry: THREE.BufferGeometry }[] }>> {
  type Meta = { proteins: { name: T; pdbId: string; footprintRadius?: number; bounds: GranuleProtein['bounds']; parts: { name: string; vertexOffset: number; vertexCount: number; indexOffset: number; indexCount: number }[] }[] };
  const [meta, bin] = await Promise.all([
    fetch(asset(`${path}.json`)).then((r) => r.json() as Promise<Meta>),
    fetch(asset(`${path}.bin`)).then((r) => r.arrayBuffer()),
  ]);
  const out = {} as Record<T, { name: T; pdbId: string; footprintRadius?: number; bounds: GranuleProtein['bounds']; parts: { name: string; geometry: THREE.BufferGeometry }[] }>;
  for (const p of meta.proteins) {
    out[p.name] = {
      name: p.name, pdbId: p.pdbId, footprintRadius: p.footprintRadius, bounds: p.bounds,
      parts: p.parts.map((q) => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bin, q.vertexOffset, q.vertexCount * 3), 3));
        g.setIndex(new THREE.BufferAttribute(new Uint32Array(bin, q.indexOffset, q.indexCount), 1));
        g.computeVertexNormals();
        return { name: q.name, geometry: g };
      }),
    };
  }
  return out;
}

/** One chain of a SNARE-site structure: residue numbers and C-alpha positions (site frame, angstrom). */
export interface SnareChain {
  resi: number[];
  ca: number[];
}

export interface SnareAtom {
  role: string;
  resi: number;
  resn: string;
  name: string;
  el: string;
  xyz: [number, number, number];
}

export type SnareState = 'closed' | 'template' | 'bundle' | 'primed' | 'cis';

/** The fusion site under a docked granule (tools/pdb/build_snare.py). */
export interface SnareData {
  membrane: number;
  gap: { docked: number; zipped: number };
  zero: Record<'vamp2' | 'stx' | 'sn1' | 'sn2', number>;
  layers: { n: number; vamp2: number; stx: number; sn1: number; sn2: number; x: number }[];
  states: Record<SnareState, { pdbId: string; chains: Record<string, SnareChain> }>;
  /** Column-major 4x4: moves the template's Munc18 onto the closed complex's Munc18. */
  munc18Closed: number[];
  zeroLayer: { atoms: SnareAtom[]; bonds: [number, number][]; hbonds: { i: number; j: number; d: number }[] };
  sytContacts: { atoms: SnareAtom[]; pairs: { i: number; j: number; d: number }[] };
  sytCaAsp: { atoms: SnareAtom[]; bonds: [number, number][]; resi: number[] };
}

export type SnareSurface = 'Munc18' | 'Syt1-C2B' | 'Syt1-C2B-primary';

export interface Data {
  cell: THREE.Group;
  /** Low-detail mitochondrion for the cell level: outer membrane, and inner membrane with cristae. */
  mitoLod: { outer: THREE.BufferGeometry; inner: THREE.BufferGeometry };
  mito: THREE.Group;
  mitoSites: MitoSite[];
  atp: Structure;
  site: SiteData;
  respirasome: Respirasome;
  membraneProteins: Record<MembraneProtein['name'], MembraneProtein>;
  hexamer: HexamerData;
  granuleProteins: Record<GranuleProtein['name'], GranuleProtein>;
  snare: SnareData;
  snareSurfaces: Record<SnareSurface, { parts: { name: string; geometry: THREE.BufferGeometry }[] }>;
}

let data: Data | null = null;

export function getData(): Data {
  if (!data) throw new Error('data not loaded');
  return data;
}

async function loadGltf(path: string): Promise<THREE.Group> {
  const gltf = await new GLTFLoader().loadAsync(asset(path));
  return gltf.scene;
}

async function loadAtp(): Promise<Structure> {
  const [meta, bin] = await Promise.all([
    fetch(asset('data/atp-synthase.json')).then((r) => r.json() as Promise<AtpMeta>),
    fetch(asset('data/atp-synthase.bin')).then((r) => r.arrayBuffer()),
  ]);
  const n = meta.atomCount;
  const axisDir = new THREE.Vector3(...meta.axis.direction).normalize();
  return {
    meta,
    pos: new Float32Array(bin, 0, n * 3),
    element: new Uint8Array(bin, n * 12, n),
    chain: new Uint8Array(bin, n * 13, n),
    group: new Uint8Array(bin, n * 14, n),
    align: new THREE.Quaternion().setFromUnitVectors(axisDir, new THREE.Vector3(0, 1, 0)),
    axisOrigin: new THREE.Vector3(...meta.axis.origin),
    axisDir,
  };
}

export async function loadAll(onProgress: (done: number, total: number) => void): Promise<Data> {
  let done = 0;
  const total = 12;
  const tick = <T,>(p: Promise<T>) => p.then((v) => (onProgress(++done, total), v));
  const [cell, mito, sites, atp, site, lod, respirasome, membraneProteins, hexamer, granuleProteins, snare, snareSurfaces] = await Promise.all([
    tick(loadGltf('models/cell.glb')),
    tick(loadGltf('models/mitochondrion.glb')),
    tick(fetch(asset('models/mitochondrion-sites.json')).then((r) => r.json() as Promise<{ sites: MitoSite[] }>)),
    tick(loadAtp()),
    tick(fetch(asset('data/atp-synthase-site.json')).then((r) => r.json() as Promise<SiteData>)),
    tick(loadGltf('models/mitochondrion-lod.glb')),
    tick(loadRespirasome()),
    tick(loadMembraneProteins()),
    tick(fetch(asset('data/insulin-hexamer.json')).then((r) => r.json() as Promise<HexamerData>)),
    tick(loadSurfaces<GranuleProtein['name']>('data/granule-proteins')),
    tick(fetch(asset('data/snare.json')).then((r) => r.json() as Promise<SnareData>)),
    tick(loadSurfaces<SnareSurface>('data/snare-surfaces')),
  ]);
  const geometryOf = (name: string) => {
    const m = lod.getObjectByName(name) as THREE.Mesh | undefined;
    if (!m) throw new Error(`mitochondrion-lod.glb has no ${name}`);
    return m.geometry;
  };
  data = { cell, mito, mitoSites: sites.sites, atp, site, respirasome, membraneProteins, hexamer, granuleProteins, snare, snareSurfaces, mitoLod: { outer: geometryOf('Outer'), inner: geometryOf('Inner') } };
  return data;
}
