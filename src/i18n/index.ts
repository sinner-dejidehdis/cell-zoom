// All interface text lives in language files. Only Chinese exists for now;
// adding English later means adding en.json with the same keys.
import zh from './zh.json';

// The page shows only each level's name. The rest of a level's text (what it is, steps, what is
// simplified, sources) is kept here as the record of where its numbers and structures come from.
export type LevelText = {
  name: string;
  hint: string;
  what: string;
  doing: string;
  rules: string;
  simplified: string[];
  sources: { label: string; url: string }[];
  /** Step-by-step mechanism, for levels that show one (the 3D view follows the chosen step). */
  steps?: { title: string; basis: string; body: string }[];
};

const dict = zh;

export const ui = dict.app;

export function levelText(key: string): LevelText {
  return (dict.levels as Record<string, LevelText>)[key];
}
