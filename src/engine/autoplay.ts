// Mechanism steps play by themselves, one after another and round again, while their level is shown.
import { useEffect } from 'react';
import type { LevelId } from '../content/levels';
import { setStep } from './store';

/** Seconds each step stays on screen; each step's own animation finishes within its time. */
const DURATIONS: Partial<Record<LevelId, number[]>> = {
  // The last hexamer step is the release loop (8 s), shown twice.
  'insulin-hexamer': [6, 6, 7, 7, 16],
  // The fusion step streams insulin out through the pore for a few seconds before the loop restarts.
  'snare-complex': [7, 8, 9, 9, 12],
};

export function useAutoplay(level: LevelId): void {
  useEffect(() => {
    const durations = DURATIONS[level];
    if (!durations) return;
    let i = 0;
    let timer = 0;
    const show = () => {
      setStep(level, i);
      timer = window.setTimeout(() => {
        i = (i + 1) % durations.length;
        show();
      }, durations[i] * 1000);
    };
    show();
    return () => window.clearTimeout(timer);
  }, [level]);
}
