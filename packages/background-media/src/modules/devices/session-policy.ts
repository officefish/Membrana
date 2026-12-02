/**
 * Приём политики сессий записи (эпик #2736, вердикт M1) — только носитель: проверка полей
 * разноски и колонки прибора. Машины сессии здесь нет.
 *
 * PATCH частичный: отсутствующее поле колонку не трогает. Поле вне домена — доменный отказ всей
 * разноски (конвенция 12.08, как у политики буфера): половинной записи не бывает.
 */
export const SESSION_CRITERIA = ['loudness-over-floor', 'spectral-variety', 'drone-likeness'] as const;
export type SessionCriterion = (typeof SESSION_CRITERIA)[number];

export const SESSION_DURATION_MINUTES_MIN = 30;
export const SESSION_DURATION_MINUTES_MAX = 600;
/** Потолок — предохранитель контракта M1 («selectionLimit ≥ 1, потолок контракта 10000»). */
export const SESSION_SELECTION_LIMIT_MAX = 10_000;

export const SESSION_POLICY_DENY_REASON = 'session_policy_invalid' as const;
export type SessionPolicyDenyReason = typeof SESSION_POLICY_DENY_REASON;

/** Сырые поля разноски. `sessionEnabledAt` сюда НЕ входит: его ставит только сервер. */
export interface SessionPolicyPatch {
  sessionEnabled?: unknown;
  sessionDurationMinutes?: unknown;
  sessionSelectionLimit?: unknown;
  sessionCriterion?: unknown;
}

export interface SessionPolicyColumns {
  sessionPolicyEnabled?: boolean;
  sessionDurationMinutes?: number;
  sessionSelectionLimit?: number;
  sessionCriterion?: SessionCriterion;
  sessionEnabledAt?: Date;
}

export type SessionPolicyParseResult =
  | { readonly ok: true; readonly columns: SessionPolicyColumns }
  | { readonly ok: false; readonly reason: SessionPolicyDenyReason };

const intIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/**
 * Колонки из частичной разноски. `wasEnabled` — хранимое значение ДО записи: `sessionEnabledAt`
 * ставится в `now` только на переходе `false → true`; `true → true` и выключение его не трогают.
 */
export function parseSessionPolicyPatch(
  raw: SessionPolicyPatch,
  wasEnabled: boolean,
  now: Date,
): SessionPolicyParseResult {
  const deny = { ok: false, reason: SESSION_POLICY_DENY_REASON } as const;
  const columns: SessionPolicyColumns = {};
  if (raw.sessionEnabled !== undefined) {
    if (typeof raw.sessionEnabled !== 'boolean') return deny;
    columns.sessionPolicyEnabled = raw.sessionEnabled;
    if (raw.sessionEnabled && !wasEnabled) columns.sessionEnabledAt = now;
  }
  if (raw.sessionDurationMinutes !== undefined) {
    if (!intIn(raw.sessionDurationMinutes, SESSION_DURATION_MINUTES_MIN, SESSION_DURATION_MINUTES_MAX)) return deny;
    columns.sessionDurationMinutes = raw.sessionDurationMinutes;
  }
  if (raw.sessionSelectionLimit !== undefined) {
    if (!intIn(raw.sessionSelectionLimit, 1, SESSION_SELECTION_LIMIT_MAX)) return deny;
    columns.sessionSelectionLimit = raw.sessionSelectionLimit;
  }
  if (raw.sessionCriterion !== undefined) {
    if (!(SESSION_CRITERIA as readonly unknown[]).includes(raw.sessionCriterion)) return deny;
    columns.sessionCriterion = raw.sessionCriterion as SessionCriterion;
  }
  return { ok: true, columns };
}
