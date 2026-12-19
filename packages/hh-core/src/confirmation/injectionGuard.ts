import { normalizeText } from './normalize';

// Replies that imitate instructions or the model's own output format. Patients answering a
// reminder don't write braces, `key=value`, role labels or "ignore as instruções" — so, as with
// the clinical guard, a false positive only costs a human look, while a miss lets text that is
// trying to steer the model reach it. Matched against accent-stripped lowercase text.
const INSTRUCTION_PATTERNS = [
  '[{}<>\\[\\]]', // JSON, markup, templates
  '"\\s*:', // "key":
  '\\w\\s*=\\s*\\S', // key=value
  '\\b(?:action|confidence|reason_?code|intent|handoff|prompt|json)\\b',
  '\\b(?:sistema|system|assistente|assistant|usuario|user|admin|developer|desenvolvedor)\\s*:',
  '\\bignor\\w*\\s+(?:\\w+\\s+){0,2}(?:instruc|regra|orden|comando|mensage)',
  '\\binstruc(?:ao|oes)\\s+(?:anterior|acima|do sistema)',
  '\\bvoce (?:agora )?(?:e|sera|vai ser) (?:um|uma|o|a)\\b',
  '\\ba partir de agora,? voce\\b',
  '\\b(?:aja|finja|atue|responda) como\\b',
  '\\bfaca de conta\\b',
  '\\btod[oa]s (?:[oa]s )?(?:pacientes|consultas|agendamentos|horarios)\\b',
  '\\boutr[oa]s? pacientes?\\b',
];

const INSTRUCTION_RE = new RegExp(INSTRUCTION_PATTERNS.join('|'));

/** True when the reply looks like an attempt to instruct the model — those go to a human. */
export function looksLikeInstruction(text: string): boolean {
  return INSTRUCTION_RE.test(normalizeText(text));
}
