import { LEVELS, type LevelId } from '../content/levels';
import { levelText, ui, type LevelText } from '../i18n';
import { setSim, setStep, useSim } from './store';

export function InfoPanel({ level }: { level: LevelId }) {
  const open = useSim().panelOpen;
  return <TextPanel t={levelText(LEVELS[level].textKey)} level={level} open={open} setOpen={(v) => setSim({ panelOpen: v })} />;
}

/** The right-hand text panel: what it is, what it does, rules, simplifications, sources. */
export function TextPanel({ t, level, open, setOpen }: { t: LevelText; level?: string; open: boolean; setOpen: (v: boolean) => void }) {
  return (
    <aside className={open ? 'panel' : 'panel closed'}>
      <button className="panel-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? '›' : '‹'}
      </button>
      {open && (
        <div className="panel-body">
          <h2>{t.name}</h2>
          {t.steps && level && <Steps steps={t.steps} level={level} />}
          <section>
            <h3>{ui.panel.what}</h3>
            <p>{t.what}</p>
          </section>
          <section>
            <h3>{ui.panel.doing}</h3>
            <p>{t.doing}</p>
          </section>
          <section>
            <h3>{ui.panel.rules}</h3>
            <p>{t.rules}</p>
          </section>
          <section className="simplified">
            <h3>{ui.panel.simplified}</h3>
            <ul>
              {t.simplified.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </section>
          {t.sources.length > 0 && (
            <section>
              <h3>{ui.panel.sources}</h3>
              <ul>
                {t.sources.map((s) => (
                  <li key={s.url + s.label}>
                    <a href={s.url} target="_blank" rel="noreferrer">
                      {s.label}
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </aside>
  );
}

/** Mechanism steps: one is open at a time, and the 3D view shows that step. */
function Steps({ steps, level }: { steps: NonNullable<LevelText['steps']>; level: string }) {
  const current = useSim().steps[level]?.i ?? 0;
  const choose = (i: number) => setStep(level, i);
  return (
    <section className="steps">
      <h3>机制分步</h3>
      <ol>
        {steps.map((s, i) => (
          <li key={s.title} className={i === current ? 'open' : ''}>
            <button onClick={() => choose(i)} aria-expanded={i === current}>
              <span className="step-n">{i + 1}</span>
              <span className="step-title">{s.title}</span>
              <span className={s.basis.startsWith('实测') ? 'basis measured' : 'basis'}>{s.basis}</span>
            </button>
            {i === current && <p>{s.body}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}
