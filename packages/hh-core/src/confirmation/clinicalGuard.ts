import { normalizeText } from './normalize';

// Matched against accent-stripped lowercase text, each anchored at a word start. Stems cover
// inflections (sangr → sangue/sangramento/sangrando). Erring toward false positives is the
// point: a false positive only costs a human look, a false negative lets the model see it.
const CLINICAL_PATTERNS = [
  'dor(?:es)?\\b',
  'doi\\b',
  'doendo',
  'febre',
  'sangr',
  'sangue',
  'remedio',
  'medicament',
  'medicac',
  'receita',
  'exame',
  'resultado',
  'sintoma',
  'piorou',
  'piorando',
  'piorei',
  'urgen',
  'emergen',
  'alergi',
  'gravid',
  'gestant',
  'dose',
  'vomit',
  'diarreia',
  'tontura',
  'desmai',
  'inchad',
  'inchac',
  'falta de ar',
  'respira',
  'infec',
  'pressao (?:alta|baixa)',
  'diabet',
  'glicemia',
  'ferida',
  'cirurgia',
  'internad',
  'hospital',
  'convuls',
  'machuc',
];

const CLINICAL_RE = new RegExp(`\\b(?:${CLINICAL_PATTERNS.join('|')})`);

/** True when the reply touches a clinical topic — those always go to a human, never the model. */
export function mentionsClinicalTopic(text: string): boolean {
  return CLINICAL_RE.test(normalizeText(text));
}
