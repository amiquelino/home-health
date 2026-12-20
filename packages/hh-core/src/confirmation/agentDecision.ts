import type { ConfirmationIntent } from './types';

export const CLASSIFICATION_ACTIONS = ['confirm', 'reschedule', 'review', 'handoff'] as const;
export type ClassificationAction = (typeof CLASSIFICATION_ACTIONS)[number];

/** Reasons the model may give — short codes only, so audits never carry free text. */
export const MODEL_REASON_CODES = [
  'confirms-attendance',
  'asks-new-time',
  'cannot-attend',
  'asks-question',
  'unclear',
] as const;
export type ModelReasonCode = (typeof MODEL_REASON_CODES)[number];

/** Reasons set by our own code, never by the model. */
export type SystemReasonCode =
  | 'clinical'
  | 'suspicious-input'
  | 'shadow-mode'
  | 'model-unavailable'
  | 'invalid-output'
  | 'low-confidence';
export type AgentReasonCode = ModelReasonCode | SystemReasonCode;

/**
 * JSON schema the model's output is constrained to. `reasonCode` comes first so the model
 * commits to why before it picks what.
 */
export const CLASSIFICATION_SCHEMA = {
  type: 'object',
  properties: {
    reasonCode: { type: 'string', enum: [...MODEL_REASON_CODES] },
    action: { type: 'string', enum: [...CLASSIFICATION_ACTIONS] },
    confidence: { type: 'string', enum: ['high', 'low'] },
  },
  required: ['reasonCode', 'action', 'confidence'],
  additionalProperties: false,
} as const;

export interface AgentDecision {
  intent: ConfirmationIntent;
  reasonCode: AgentReasonCode;
}

const ACTION_TO_INTENT: Record<ClassificationAction, ConfirmationIntent> = {
  confirm: 'confirm',
  reschedule: 'reschedule',
  // Same as a bare "não" today: staff reviews it, nothing gets cancelled automatically.
  review: 'cancel',
  handoff: 'handoff',
};

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

/**
 * Turns the model's raw output into an intent. Every failure mode — no output, unparseable or
 * off-schema output, low confidence — becomes a handoff, never a guess.
 */
export function interpretClassification(raw: string | null): AgentDecision {
  if (raw === null) return { intent: 'handoff', reasonCode: 'model-unavailable' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { intent: 'handoff', reasonCode: 'invalid-output' };
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return { intent: 'handoff', reasonCode: 'invalid-output' };
  }
  const { action, confidence, reasonCode } = parsed as Record<string, unknown>;
  if (
    !isOneOf(CLASSIFICATION_ACTIONS, action) ||
    !isOneOf(['high', 'low'] as const, confidence) ||
    !isOneOf(MODEL_REASON_CODES, reasonCode)
  ) {
    return { intent: 'handoff', reasonCode: 'invalid-output' };
  }

  if (confidence === 'low') return { intent: 'handoff', reasonCode: 'low-confidence' };
  return { intent: ACTION_TO_INTENT[action], reasonCode };
}
