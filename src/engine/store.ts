// A tiny shared store for state that both the DOM interface and the 3D scenes read.
import { useSyncExternalStore } from 'react';

export interface SimState {
  playing: boolean;
  showInhibitor: boolean;
  /** Whether the info panel is open; the 3D view shifts left so nothing is hidden behind it. */
  panelOpen: boolean;
  /** Draw only one in ten insulin granules, to see past them. */
  sparseGranules: boolean;
  /** Cut the cell open with a plane, like a textbook drawing, to show the inside. */
  cutaway: boolean;
  /** Organelles and particles move (real time). */
  motion: boolean;
  /**
   * Which mechanism step each level with steps shows (index into its steps), when that last changed
   * (performance.now(), so the scene can animate the change), and the step shown before.
   */
  steps: Record<string, StepState>;
}

export interface StepState {
  i: number;
  at: number;
  from: number;
}

let state: SimState = { playing: true, showInhibitor: false, panelOpen: true, sparseGranules: false, cutaway: true, motion: true,
  steps: { 'insulin-hexamer': { i: 2, at: 0, from: 2 }, 'snare-complex': { i: 0, at: 0, from: 0 } } };
const listeners = new Set<() => void>();

export function getSim(): SimState {
  return state;
}

export function setSim(patch: Partial<SimState>): void {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function stepOf(level: string): StepState {
  return state.steps[level] ?? { i: 0, at: 0, from: 0 };
}

/** Show step i (choosing the step on show again replays it). */
export function setStep(level: string, i: number): void {
  const cur = stepOf(level);
  setSim({ steps: { ...state.steps, [level]: { i, from: cur.i, at: performance.now() } } });
}

export function useSim(): SimState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

// DOM nodes the render loop writes to directly, so per-frame updates do not re-render React.
export const domRefs: {
  scaleBar: HTMLDivElement | null;
  scaleLabel: HTMLSpanElement | null;
  notice: HTMLDivElement | null;
  ladderMarker: HTMLDivElement | null;
  ladderLabel: HTMLSpanElement | null;
} = { scaleBar: null, scaleLabel: null, notice: null, ladderMarker: null, ladderLabel: null };
