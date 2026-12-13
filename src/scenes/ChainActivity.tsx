// The respiratory chain at work, on the mitochondrion level.
//   yellow dots  - electrons, along the cofactor route measured in PDB 5XTH (FMN -> Fe-S chain -> N2 -> Q ->
//                  complex III Qo -> Rieske -> c1 -> cytochrome c -> CuA -> heme a -> heme a3/CuB);
//   red dots     - protons: pumped from the matrix into the crista lumen by complexes I, III and IV, and
//                  flowing back to the matrix through the ATP synthases;
//   green dots   - ATP leaving the F1 head, then leaving the mitochondrion through ANT (inner membrane) and
//                  VDAC (outer membrane), one orange ADP coming in for each;
//   blue dots    - Ca2+ entering through VDAC and the calcium uniporter (MCU), more when the model's Ca2+ rises.
// Counts per pair of electrons are the textbook values (I: 4 H+, III: 4 H+ released to the lumen,
// IV: 2 H+ pumped + 2 used to make water); 8 H+ turn the human c8 ring once and make 3 ATP (Watt et al. 2010).
// Pace: slowed down a great deal (an ATP synthase turns about 100 times a second at full speed, Watt et al.
// 2010) and scaled with the glycolytic flux of the beta-cell model. Dot sizes are illustrative.
import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { ATP_IN_MITO } from '../engine/anchors';
import { getData } from '../engine/data';
import { getSim } from '../engine/store';
import { VGK_MAX } from '../sim/betaCell';
import { sim } from '../sim/client';
import { contactSites } from './Contacts';
import type { Transporters } from './MembraneProteins';
import type { Placement } from './Respirasomes';

const CAPACITY = 6000;
/** NADH (electron pairs) per supercomplex per second on screen, at the largest glycolytic flux. */
const CYCLES_MAX = 2;
const COLOR = { e: new THREE.Color('#fff35c'), h: new THREE.Color('#ff4d6d'), atp: new THREE.Color('#8cff7a'), adp: new THREE.Color('#ffa23a'), ca: new THREE.Color('#4dd2ff') };
const RADIUS = { e: 8, h: 7, atp: 9, adp: 9, ca: 7 }; // angstrom, illustrative
/** Ca2+ ions per uniporter per second on screen at 0.5 uM submembrane Ca2+ in the model (illustrative). */
const CA_PER_MCU = 1.5;
/** Ca2+ handed from the ER to the mitochondrion at the contact, per second on screen (illustrative: the
 * beta-cell model has no ER Ca2+ release, so this does not follow the model). */
const ER_CA_RATE = 1.5;
const IDENTITY = new THREE.Matrix4();

interface Particle {
  keys: Float32Array; // x, y, z, t (t relative to start, s) per key, in mitochondrion units
  n: number;
  start: number;
  fade: number; // seconds spent shrinking after the last key
  radius: number;
  color: THREE.Color;
}

const tmpV = new THREE.Vector3();

function rand(a: number, b: number) {
  return a + Math.random() * (b - a);
}

/** Submembrane Ca2+ of the beta-cell model, scaled so 0.5 uM -> 1 (illustrative scale). */
function modelCa(): number {
  return THREE.MathUtils.clamp((sim.latest?.cam ?? 0) / 0.5, 0, 2);
}

/** Relative glycolytic flux into the mitochondria in the beta-cell model, 0..1. */
function modelFlux(): number {
  const v = sim.latest?.vgapdh ?? 0;
  return THREE.MathUtils.clamp(v / (2 * VGK_MAX), 0, 1);
}

export function ChainActivity({ placements, atpMatrices, transporters, active }: { placements: Placement[]; atpMatrices: THREE.Matrix4[]; transporters: Transporters; active: boolean }) {
  const { respirasome: R } = getData();
  // Two pools: electrons run inside the proteins, so they are drawn on top of everything (otherwise the
  // whole route would be hidden); protons and ATP are drawn normally.
  const [mesh, onTop] = useMemo(() => [false, true].map((top) => {
    const m = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshBasicMaterial({ toneMapped: false, depthTest: !top }), CAPACITY);
    if (top) m.renderOrder = 20;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.setColorAt(0, COLOR.e);
    m.count = 0;
    m.frustumCulled = false;
    m.raycast = () => {};
    m.userData.noPivot = true;
    return m;
  }), []);

  const state = useRef({
    t: 0,
    flux: 0,
    particles: [] as Particle[],
    cycle: placements.map(() => Math.random()),
    atpH: atpMatrices.map(() => Math.random() * 3),
    atpMade: atpMatrices.map(() => 0),
    ca: 0,
    caLevel: 0,
    erCa: 0,
  });
  const contacts = useMemo(() => contactSites(60), []);

  // Electron route timing (seconds after the cycle starts) for each key of R.electronPath.
  const route = useMemo(() => {
    const keys = R.electronPath;
    const times: number[] = [0];
    for (let i = 1; i < keys.length; i++) {
      const label = keys[i].label;
      const hop = label.startsWith('Q (Qo') ? 0.9 : label === 'cyt c' || label === 'CuA' ? 0.45 : 0.12;
      times.push(times[i - 1] + hop);
    }
    const at = (label: string) => times[keys.findIndex((k) => k.label.startsWith(label))];
    return { keys, times, tQ: at('Q (complex I)'), tQo: at('Q (Qo'), tA3: times[times.length - 1] };
  }, [R]);

  useFrame((_, delta) => {
    const s = state.current;
    if (!active) {
      mesh.visible = onTop.visible = false;
      return;
    }
    mesh.visible = onTop.visible = true;
    const running = getSim().playing && getSim().motion;
    const dt = running ? Math.min(delta, 0.05) : 0;
    s.t += dt;
    s.flux += (modelFlux() - s.flux) * Math.min(1, dt * 0.7);

    const spawn = (kind: keyof typeof COLOR, m: THREE.Matrix4, local: number[][], times: number[], t0: number, fade = 0.35) => {
      if (s.particles.length >= CAPACITY) return;
      const keys = new Float32Array(local.length * 4);
      local.forEach((p, i) => {
        tmpV.set(p[0], p[1], p[2]).applyMatrix4(m);
        keys.set([tmpV.x, tmpV.y, tmpV.z, t0 + times[i]], i * 4);
      });
      s.particles.push({ keys, n: local.length, start: t0, fade, radius: RADIUS[kind] * ATP_IN_MITO, color: COLOR[kind] });
    };

    // Complexes: one electron pair per cycle; the yellow dot follows one electron of the pair.
    const sites = R.protonSites;
    placements.forEach((pl, i) => {
      s.cycle[i] += CYCLES_MAX * s.flux * dt;
      if (s.cycle[i] < 1) return;
      s.cycle[i] -= 1;
      const t0 = s.t;
      const m = pl.matrix;
      spawn('e', m, route.keys.map((k) => k.xyz), route.times, t0, 0.2);
      const cross = (x: number, z: number, at: number) => {
        const a = rand(0, Math.PI * 2);
        const d = rand(15, 40);
        spawn('h', m, [[x, 45, z], [x, 0, z], [x, -35, z], [x + d * Math.cos(a), rand(-60, -110), z + d * Math.sin(a)]], [0, 0.3, 0.6, 1.8].map((v) => v + at), t0);
      };
      // Complex I: one proton through each of its four channels when quinone is reduced.
      for (const [x, z] of sites.I) cross(x + rand(-6, 6), z + rand(-6, 6), route.tQ);
      // Complex III: four protons released into the lumen at the Qo site (Q cycle, both quinols of the cycle).
      for (let k = 0; k < 4; k++) {
        const [x, z] = sites.III[0];
        const a = rand(0, Math.PI * 2);
        const d = rand(15, 45);
        spawn('h', m, [[x, -17, z], [x + d * Math.cos(a), rand(-60, -110), z + d * Math.sin(a)]], [0, 1.4].map((v) => v + route.tQo + k * 0.1), t0);
      }
      // Complex IV: two protons pumped across, two taken from the matrix to make water at heme a3-CuB.
      const [x4, z4] = sites.IV[0];
      cross(x4 + 6, z4, route.tA3);
      cross(x4 - 6, z4 + 6, route.tA3 + 0.15);
      const a3 = route.keys[route.keys.length - 1].xyz;
      for (let k = 0; k < 2; k++) spawn('h', m, [[a3[0] + rand(-20, 20), 50, a3[2] + rand(-20, 20)], a3], [0, 0.6].map((v) => v + route.tA3 - 0.6 + k * 0.2), t0, 0.1);
    });

    // ATP out, ADP in: one exchange by a random ANT, then a pass through a random VDAC, per ATP made.
    const pick = (list: THREE.Matrix4[]) => list[Math.floor(Math.random() * list.length)];
    const through = (kind: 'atp' | 'adp' | 'ca', m: THREE.Matrix4, fromY: number, toY: number, delay: number) => {
      const a = rand(0, Math.PI * 2);
      const d = rand(10, 30);
      spawn(kind, m, [[d * Math.cos(a), fromY, d * Math.sin(a)], [0, fromY * 0.4, 0], [0, toY * 0.4, 0], [d * Math.sin(a), toY, d * Math.cos(a)]], [0, 0.4, 0.9, 1.5].map((v) => v + delay), s.t, 0.3);
    };
    const exchange = () => {
      const d = rand(1.5, 3);
      if (transporters.ant.length) {
        const m = pick(transporters.ant);
        through('atp', m, 60, -60, d); // ANT: +y is the matrix
        through('adp', m, -60, 60, d + 0.2);
      }
      if (transporters.vdac.length) {
        const m = pick(transporters.vdac);
        through('atp', m, 50, -60, d + 1.2); // VDAC: +y is the inside
        through('adp', m, -60, 50, d + 1.4);
      }
    };
    // Ca2+ in through VDAC and the uniporter.
    s.caLevel += (modelCa() - s.caLevel) * Math.min(1, dt * 0.7);
    s.ca += CA_PER_MCU * s.caLevel * transporters.mcu.length * dt;
    while (s.ca >= 1) {
      s.ca -= 1;
      if (transporters.vdac.length) through('ca', pick(transporters.vdac), -60, 50, 0);
      if (transporters.mcu.length) through('ca', pick(transporters.mcu), -110, 90, 1.2); // MCU: +y is the matrix
    }

    // Ca2+ from the ER lumen across the ~10 nm gap, through the outer membrane (VDAC) and the uniporter.
    s.erCa += ER_CA_RATE * dt;
    while (s.erCa >= 1) {
      s.erCa -= 1;
      const c = contacts[Math.floor(Math.random() * contacts.length)];
      const inward = new THREE.Vector3(0, c.ibm.y, c.ibm.z).normalize().multiplyScalar(-0.25);
      const pts = [c.erCentre, c.er, c.omm, c.ibm, c.ibm.clone().add(inward)].map((v) => [v.x, v.y, v.z]);
      spawn('ca', IDENTITY, pts, [0, 0.6, 1.1, 1.7, 2.6], s.t, 0.3);
    }

    // ATP synthases: on average they take back as many protons as the complexes pump (10 per electron pair).
    const perSynthase = (10 * CYCLES_MAX * s.flux * placements.length) / Math.max(1, atpMatrices.length);
    atpMatrices.forEach((m, i) => {
      s.atpH[i] += perSynthase * dt;
      while (s.atpH[i] >= 1) {
        s.atpH[i] -= 1;
        const th = rand(0, Math.PI * 2);
        const r = 42;
        const turn = Math.PI / 4; // one c subunit = 1/8 of a turn per proton
        spawn('h', m, [
          [r * 1.6 * Math.cos(th), -70, r * 1.6 * Math.sin(th)],
          [r * Math.cos(th), -8, r * Math.sin(th)],
          [r * Math.cos(th + turn), 8, r * Math.sin(th + turn)],
          [r * 1.3 * Math.cos(th + turn), 40, r * 1.3 * Math.sin(th + turn)],
        ], [0, 0.8, 1.1, 1.6], s.t);
        // 8 protons, 3 ATP.
        s.atpMade[i] += 3 / 8;
        while (s.atpMade[i] >= 1) {
          s.atpMade[i] -= 1;
          const dir = new THREE.Vector3(rand(-1, 1), rand(-0.2, 0.6), rand(-1, 1)).normalize();
          spawn('atp', m, [[dir.x * 50, 135 + dir.y * 50, dir.z * 50], [dir.x * 110, 135 + dir.y * 110, dir.z * 110]], [1.2, 2.6], s.t, 0.5);
          exchange();
        }
      }
    });

    // Draw.
    const out = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const sc = new THREE.Vector3();
    const count = [0, 0];
    s.particles = s.particles.filter((p) => {
      const k = p.keys;
      const last = (p.n - 1) * 4;
      if (s.t > k[last + 3] + p.fade) return false;
      if (s.t < k[3]) return true; // not started yet
      let size = p.radius;
      if (s.t >= k[last + 3]) {
        tmpV.set(k[last], k[last + 1], k[last + 2]);
        size *= 1 - (s.t - k[last + 3]) / p.fade;
      } else {
        let j = 0;
        while (s.t > k[(j + 1) * 4 + 3]) j++;
        const a = j * 4;
        const b = a + 4;
        const f = (s.t - k[a + 3]) / Math.max(1e-6, k[b + 3] - k[a + 3]);
        tmpV.set(k[a] + (k[b] - k[a]) * f, k[a + 1] + (k[b + 1] - k[a + 1]) * f, k[a + 2] + (k[b + 2] - k[a + 2]) * f);
      }
      const top = p.color === COLOR.e ? 1 : 0;
      const target = top ? onTop : mesh;
      const n = count[top];
      if (n < CAPACITY) {
        target.setMatrixAt(n, out.compose(tmpV, q, sc.setScalar(size)));
        target.setColorAt(n, p.color);
        count[top]++;
      }
      return true;
    });
    [mesh, onTop].forEach((m, k) => {
      m.count = count[k];
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    });
  });

  return (
    <>
      <primitive object={mesh} />
      <primitive object={onTop} />
    </>
  );
}
