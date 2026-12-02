/**
 * Приём политики сессий записи (эпик #2736, вердикт M1) — только носитель: проверка объекта
 * `membrane.sessionPolicy` и колонки прибора. Машины сессии здесь нет.
 *
 * Имена полей — как в вердикте M1: `enabled`, `durationMinutes`, `selectionLimit`, `criterion`.
 * Объект частичный: отсутствующее поле колонку не трогает; чужие ключи (в том числе `enabledAt`)
 * не читаются. Поле вне домена — доменный отказ всей разноски (конвенция 12.08).
 */
export const SESSION_CRITERIA = ['loudness-over-floor', 'spectral-variety', 'drone-likeness'] as const;
export type SessionCriterion = (typeof SESSION_CRITERIA)[number];

export const SESSION_DURATION_MINUTES_MIN = 30;
export const SESSION_DURATION_MINUTES_MAX = 600;
/** Потолок — предохранитель контракта M1 («selectionLimit ≥ 1, потолок контракта 10000»). */
export const SESSION_SELECTION_LIMIT_MAX = 10_000;

export const SESSION_POLICY_DENY_REASON = 'session_policy_invalid' as const;
export type SessionPolicyDenyReason = typeof SESSION_POLICY_DENY_REASON;

/** Колонки прибора. `sessionEnabledAt` сюда НЕ входит: его ставит сервер условной записью. */
export interface SessionPolicyColumns {
  sessionPolicyEnabled?: boolean;
  sessionPolicyDurationMinutes?: number;
  sessionPolicySelectionLimit?: number;
  sessionPolicyCriterion?: SessionCriterion;
}

export type SessionPolicyParseResult =
  | { readonly ok: true; readonly columns: SessionPolicyColumns }
  | { readonly ok: false; readonly reason: SessionPolicyDenyReason };

const intIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Колонки из сырого `sessionPolicy`. Нет объекта — пусто: колонки остаются как были. */
export function parseSessionPolicy(raw: unknown): SessionPolicyParseResult {
  const deny = { ok: false, reason: SESSION_POLICY_DENY_REASON } as const;
  if (raw === undefined) return { ok: true, columns: {} };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return deny;
  const { enabled, durationMinutes, selectionLimit, criterion } = raw as Record<string, unknown>;
  const columns: SessionPolicyColumns = {};
  if (enabled !== undefined) {
    if (typeof enabled !== 'boolean') return deny;
    columns.sessionPolicyEnabled = enabled;
  }
  if (durationMinutes !== undefined) {
    if (!intIn(durationMinutes, SESSION_DURATION_MINUTES_MIN, SESSION_DURATION_MINUTES_MAX)) return deny;
    columns.sessionPolicyDurationMinutes = durationMinutes;
  }
  if (selectionLimit !== undefined) {
    if (!intIn(selectionLimit, 1, SESSION_SELECTION_LIMIT_MAX)) return deny;
    columns.sessionPolicySelectionLimit = selectionLimit;
  }
  if (criterion !== undefined) {
    if (!(SESSION_CRITERIA as readonly unknown[]).includes(criterion)) return deny;
    columns.sessionPolicyCriterion = criterion as SessionCriterion;
  }
  return { ok: true, columns };
}
