import type { AgentDecision, AgentReasonCode } from './agentDecision';
import type { ConfirmationIntent } from './types';

/**
 * - `off`: the model is never called; replies the rule can't read get "didn't understand".
 * - `shadow`: the model classifies, but a human always decides — its answer is only recorded,
 *   to measure it on real replies before trusting it.
 * - `on`: the model's answer is applied through `decide()`.
 */
export const AGENT_MODES = ['off', 'shadow', 'on'] as const;
export type AgentMode = (typeof AGENT_MODES)[number];

/** Anything but an exact, known value is `off` — a typo must not switch the model on. */
export function parseAgentMode(value: string | undefined): AgentMode {
  return (AGENT_MODES as readonly string[]).includes(value ?? '') ? (value as AgentMode) : 'off';
}

export interface ModeOutcome {
  intent: ConfirmationIntent;
  reasonCode: AgentReasonCode;
  /** What the model would have done, recorded in shadow mode instead of being applied. */
  suggestion?: AgentDecision;
}

/** How the model's decision is used under each mode. Not called in `off` (no model call). */
export function applyAgentMode(mode: Exclude<AgentMode, 'off'>, decision: AgentDecision): ModeOutcome {
  if (mode === 'on') return { intent: decision.intent, reasonCode: decision.reasonCode };
  return { intent: 'handoff', reasonCode: 'shadow-mode', suggestion: decision };
}

/**
 * What staff record when resolving a handoff: what the patient actually wanted. Compared with
 * shadow suggestions to measure the model; `other` covers questions and anything else.
 */
export const STAFF_OUTCOMES = ['confirm', 'reschedule', 'review', 'other'] as const;
export type StaffOutcome = (typeof STAFF_OUTCOMES)[number];

export function isStaffOutcome(value: unknown): value is StaffOutcome {
  return typeof value === 'string' && (STAFF_OUTCOMES as readonly string[]).includes(value);
}
