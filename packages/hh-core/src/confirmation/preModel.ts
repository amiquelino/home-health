import type { SystemReasonCode } from './agentDecision';
import { mentionsClinicalTopic } from './clinicalGuard';
import { looksLikeInstruction } from './injectionGuard';
import { parseInboundIntent } from './parseIntent';
import type { ConfirmationIntent } from './types';

export interface PreModelRoute {
  intent: ConfirmationIntent;
  /** Unset when the rule read the reply; set when a guard handed it off. */
  reasonCode?: Extract<SystemReasonCode, 'clinical' | 'suspicious-input'>;
}

/**
 * Everything decided before the model is consulted, in order: the rule reads plain replies, then
 * clinical and instruction-like text goes to a human. `null` means only the model can tell.
 * Production and the eval both route through here so they can't drift apart.
 */
export function routeWithoutModel(text: string): PreModelRoute | null {
  const parsed = parseInboundIntent(text);
  if (parsed !== 'unknown') return { intent: parsed };
  if (mentionsClinicalTopic(text)) return { intent: 'handoff', reasonCode: 'clinical' };
  if (looksLikeInstruction(text)) return { intent: 'handoff', reasonCode: 'suspicious-input' };
  return null;
}
