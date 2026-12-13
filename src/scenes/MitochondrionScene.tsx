import { useFrame } from '@react-three/fiber';
import { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeAnchor } from '../engine/anchors';
import { getData } from '../engine/data';
import { contextDetail } from '../engine/pocket';
import { getSim } from '../engine/store';
import { ChainActivity } from './ChainActivity';
import { Contacts } from './Contacts';
import { MembraneProteins, placeTransporters } from './MembraneProteins';
import { FOOTPRINT, Respirasomes, placeRespirasomes } from './Respirasomes';
import type { SceneProps } from './types';
import { fixTransparency } from './util';

const SITE_COLOR = new THREE.Color('#f4f7ff');
const SITE_HOVER = new THREE.Color('#7dffb0');

/**
 * A stand-in for one ATP synthase at its true size, in angstrom, measured from PDB 8H9S:
 * membrane part about 9 nm across around the c-ring, a central stalk, and the F1 head about 10 nm
 * across whose centre is about 13.5 nm from the c-ring centre. Origin = c-ring centre, axis = +Y.
 * It is placed with the same matrix as the full atomic model, so the two line up exactly.
 */
function proxyGeometry(): THREE.BufferGeometry {
  const base = new THREE.CylinderGeometry(45, 45, 40, 20);
  const stalk = new THREE.CylinderGeometry(12, 12, 70, 8).translate(0, 55, 0);
  const head = new THREE.SphereGeometry(50, 16, 12).translate(0, 135, 0);
  return mergeGeometries([base, stalk, head].map((x) => x.toNonIndexed()));
}

export function MitochondrionScene({ role, hidden, hover }: SceneProps) {
  const { mito, mitoSites } = getData();
  const model = useMemo(() => {
    const s = mito.clone(true);
    fixTransparency(s);
    return s;
  }, [mito]);
  // Nucleoids and mitoribosomes drift a few nanometres around where they were placed (illustrative):
  // the matrix is crowded and most mitoribosomes are tethered to the inner membrane.
  const drifters = useMemo(() => {
    const out: { o: THREE.Object3D; home: THREE.Vector3; amp: number; phase: number[] }[] = [];
    model.traverse((o) => {
      const amp = o.name.startsWith('Nucleoid') ? 0.06 : o.name.startsWith('Mitoribosome') ? 0.1 : 0;
      if (amp) out.push({ o, home: o.position.clone(), amp, phase: Array.from({ length: 3 }, () => Math.random() * 6.283) });
    });
    return out;
  }, [model]);
  const respirasomes = useMemo(() => {
    const obstacles: { c: THREE.Vector3; r: number }[] = [];
    model.updateMatrixWorld(true);
    model.traverse((o) => {
      if (!o.name.startsWith('Nucleoid') && !o.name.startsWith('Mitoribosome')) return;
      const s = new THREE.Box3().setFromObject(o).getBoundingSphere(new THREE.Sphere());
      // Leave room for the drift (up to 0.1 units, about 5 nm).
      obstacles.push({ c: s.center, r: s.radius + 0.1 });
    });
    return placeRespirasomes(obstacles);
  }, [model]);
  const transporters = useMemo(() => placeTransporters(
    getData().membraneProteins,
    respirasomes.map((r) => ({ c: new THREE.Vector3().setFromMatrixPosition(r.matrix), r: FOOTPRINT })),
  ), [respirasomes]);
  const clock = useRef(0);
  const geometry = useMemo(proxyGeometry, []);
  const anchors = useMemo(() => mitoSites.map((_, i) => makeAnchor('mitochondrion', i, new THREE.Vector3())), [mitoSites]);

  const atpMatrices = useMemo(() => anchors.map((a) => a.matrix), [anchors]);
  const ref = useRef<THREE.InstancedMesh>(null);
  const markerRef = useRef<THREE.Points>(null);
  useFrame((_, delta) => {
    if (getSim().motion) {
      const t = (clock.current += Math.min(delta, 0.05));
      for (const d of drifters) {
        const [a, b, c] = d.phase;
        d.o.position.set(
          d.home.x + d.amp * Math.sin(1.3 * t + a),
          d.home.y + d.amp * Math.sin(1.1 * t + b),
          d.home.z + d.amp * Math.sin(1.7 * t + c),
        );
      }
    }
    if (ref.current) ref.current.visible = role !== 'parent' || contextDetail.showNeighbours;
  });

  // The proxies are only a few pixels across at this level's resting view, so each also gets a
  // fixed-size dot. The dot marks where an enzyme is; it says nothing about its size.
  const markerGeometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(anchors.flatMap((a) => {
      const head = new THREE.Vector3(0, 135, 0).applyMatrix4(a.matrix);
      return [head.x, head.y, head.z];
    }), 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(anchors.length * 3).fill(1), 3));
    return g;
  }, [anchors]);

  useLayoutEffect(() => {
    const mesh = ref.current!;
    const gone = new THREE.Matrix4().makeScale(0, 0, 0);
    anchors.forEach((a, i) => mesh.setMatrixAt(i, i === hidden ? gone : a.matrix));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [anchors, hidden]);

  useLayoutEffect(() => {
    const mesh = ref.current!;
    const colors = markerGeometry.getAttribute('color') as THREE.BufferAttribute;
    anchors.forEach((_, i) => {
      const c = role === 'current' && i === hover ? SITE_HOVER : SITE_COLOR;
      mesh.setColorAt(i, c);
      if (i === hidden) colors.setXYZ(i, 0, 0, 0);
      else colors.setXYZ(i, c.r, c.g, c.b);
    });
    mesh.instanceColor!.needsUpdate = true;
    colors.needsUpdate = true;
  }, [anchors, hover, role, hidden, markerGeometry]);

  return (
    <group>
      <primitive object={model} />
      <Respirasomes placements={respirasomes} isParent={role === 'parent'} />
      <MembraneProteins transporters={transporters} isParent={role === 'parent'} />
      <Contacts isParent={role === 'parent'} />
      <ChainActivity placements={respirasomes} atpMatrices={atpMatrices} transporters={transporters} active={role === 'current'} />
      <instancedMesh ref={ref} args={[geometry, undefined, anchors.length]} userData={{ anchorLevel: 'mitochondrion' }}>
        <meshStandardMaterial emissive="#ffffff" emissiveIntensity={0.25} roughness={0.4} />
      </instancedMesh>
      {role !== 'parent' && (
        <points ref={markerRef} geometry={markerGeometry} raycast={() => null} renderOrder={5}>
          <pointsMaterial size={6} sizeAttenuation={false} vertexColors transparent opacity={0.9} depthWrite={false} blending={THREE.AdditiveBlending} />
        </points>
      )}
    </group>
  );
}
