import { Canvas } from '@react-three/fiber';
import { useEffect, useState } from 'react';
import { LEVELS, ORDER, pathTo, type LevelId } from './content/levels';
import { useAutoplay } from './engine/autoplay';
import { Controller, flyTo, ladderFraction, view } from './engine/Controller';
import { dockGranules } from './engine/anchors';
import { loadAll } from './engine/data';
import { hrefFor, parseHash, replaceHash } from './engine/route';
import { domRefs } from './engine/store';
import { World } from './engine/World';
import { initWorld, useWorld } from './engine/world';
import { levelText, ui } from './i18n';
import { startSim } from './sim/client';

export default function App() {
  const [progress, setProgress] = useState<{ done: number; total: number } | null>({ done: 0, total: 1 });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    loadAll((done, total) => setProgress({ done, total }))
      .then(() => {
        dockGranules();
        initWorld(parseHash(window.location.hash));
        setProgress(null);
      })
      .catch((e: unknown) => setError(String(e)));
  }, []);

  if (error) return <div className="loading">加载失败：{error}</div>;
  if (progress) {
    return (
      <div className="loading">
        <span>{ui.loading}</span>
        <div className="loading-bar"><div style={{ width: `${(progress.done / progress.total) * 100}%` }} /></div>
      </div>
    );
  }
  return <Viewer />;
}

function Viewer() {
  const w = useWorld();
  const level = w.level;
  const def = LEVELS[level];
  const crumbs = pathTo(level);
  // Scenes mount once the canvas has attached its pointer events. Before that, drei's Html labels pick a
  // different parent element, move when the events attach, and the move can leave one label empty.
  const [eventsReady, setEventsReady] = useState(false);

  useEffect(() => replaceHash(level), [level]);
  // The glucose model runs all the time in the background and drives what the cell does.
  useEffect(() => startSim(), []);
  useAutoplay(level);
  useEffect(() => {
    const onHash = () => flyTo(parseHash(window.location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const zoomBy = (logFactor: number) => {
    view.pivot.copy(view.target);
    view.autopilot = null;
    view.lastInput = performance.now();
    view.pendingZoom += logFactor;
  };

  return (
    <div className="app">
      <div className="stage">
        <Canvas camera={{ fov: 40 }} dpr={[1, 2]} gl={{ logarithmicDepthBuffer: true, antialias: true }} onCreated={() => setEventsReady(true)}>
          <color attach="background" args={['#0d1420']} />
          <ambientLight intensity={0.55} />
          <directionalLight position={[5, 8, 6]} intensity={1.6} />
          <directionalLight position={[-6, -3, -4]} intensity={0.45} color="#9ec5ff" />
          {eventsReady && <World />}
          <Controller />
        </Canvas>
      </div>

      <header className="top">
        <nav className="crumbs" aria-label="层级">
          {crumbs.map((id, i) => {
            const name = levelText(LEVELS[id].textKey).name;
            return (
              <span key={id}>
                {i > 0 && <span className="sep">/</span>}
                {id === level ? (
                  <span className="current">{name}</span>
                ) : (
                  <a href={hrefFor(id)} onClick={(e) => { e.preventDefault(); flyTo(id); }}>
                    {name}
                  </a>
                )}
              </span>
            );
          })}
        </nav>
      </header>

      <Ladder level={level} />

      <div className="notice" ref={(el) => { domRefs.notice = el; }}>{ui.noDeeper}</div>

      <div className="hint">
        <span className="zoom-buttons">
          <button onClick={() => zoomBy(-0.7)} aria-label={ui.zoomIn}>＋</button>
          <button onClick={() => zoomBy(0.7)} aria-label={ui.zoomOut}>－</button>
        </span>
        {def.parent && (
          <button className="back" onClick={() => flyTo(def.parent!)}>
            ← {ui.back}
          </button>
        )}
      </div>

      <div className="scale">
        <div className="scale-bar" ref={(el) => { domRefs.scaleBar = el; }} />
        <span ref={(el) => { domRefs.scaleLabel = el; }} />
      </div>

    </div>
  );
}

/** Every level on one logarithmic ruler, with a marker for how wide the current view is. */
function Ladder({ level }: { level: LevelId }) {
  const path = pathTo(level);
  return (
    <div className="ladder" aria-label={ui.ladder}>
      <div className="ladder-rail" />
      {ORDER.map((id) => {
        const L = LEVELS[id];
        return (
          <button
            key={id}
            className={id === level ? 'rung current' : path.includes(id) || pathTo(id).includes(level) ? 'rung' : 'rung other'}
            style={{ top: `${ladderFraction(L.sizeMeters) * 100}%` }}
            onClick={() => flyTo(id)}
          >
            <span className="rung-name">{levelText(L.textKey).name}</span>
            <span className="rung-size">{formatSize(L.sizeMeters)}</span>
          </button>
        );
      })}
      <div className="ladder-marker" ref={(el) => { domRefs.ladderMarker = el; }}>
        <span className="ladder-marker-label">
          {ui.viewWidth} <span ref={(el) => { domRefs.ladderLabel = el; }} />
        </span>
      </div>
    </div>
  );
}

function formatSize(m: number): string {
  if (m >= 1e-6) return `${+(m / 1e-6).toPrecision(2)} µm`;
  return `${+(m / 1e-9).toPrecision(2)} nm`;
}
