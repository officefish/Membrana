/**
 * ПОЛИТИКА СЕССИИ — origin в кабинете (p1 #2736, вердикт M1 заседания `device-recording-sessions`).
 * Четыре поля, одни имена в хранении мембраны, в рассылке и в документе (`SESSION_POLICY.md`).
 * Словарь критерия — существующий `DOWNGRADE_CRITERIA`, второго словаря нет. Модуль ЧИСТЫЙ.
 */
import { DEFAULT_DOWNGRADE_CRITERION, isDowngradeCriterion, type DowngradeCriterion } from '../../domain/downgrade-policy';

export interface SessionPolicy {
  readonly enabled: boolean;
  readonly durationMinutes: number;
  readonly selectionLimit: number;
  readonly criterion: DowngradeCriterion;
}

export const SESSION_POLICY_BOUNDS = { durationMinutes: { min: 30, max: 600 }, selectionLimit: { min: 1, max: 10000 } } as const;

const DEFAULTS = { enabled: false, durationMinutes: 240, selectionLimit: 200, criterion: DEFAULT_DOWNGRADE_CRITERION } as const;
export const DEFAULT_SESSION_POLICY: SessionPolicy = Object.freeze(DEFAULTS);

/** Закрытый список причин отказа записи (конвенция 12.08: `200 { ok:false, reason }`). */
export type SessionPolicyDenyReason =
  | ('enabled_invalid' | 'duration_out_of_range' | 'selection_limit_out_of_range')
  | ('unknown_criterion' | 'binding_invalid')
  | 'binding_active' // правка политики прибора при стоящей привязке была бы молчаливым no-op
  | 'node_not_paired';

const inBounds = (value: unknown, { min, max }: { min: number; max: number }): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/** Гейт записи: все четыре поля обязательны и в границах; иначе не пишется ничего. */
export function parseSessionPolicy(raw: unknown): { ok: true; policy: SessionPolicy } | { ok: false; reason: SessionPolicyDenyReason } {
  const { enabled, durationMinutes, selectionLimit, criterion } = (raw ?? {}) as Record<string, unknown>;
  if (typeof enabled !== 'boolean') return { ok: false, reason: 'enabled_invalid' };
  if (!inBounds(durationMinutes, SESSION_POLICY_BOUNDS.durationMinutes)) return { ok: false, reason: 'duration_out_of_range' };
  if (!inBounds(selectionLimit, SESSION_POLICY_BOUNDS.selectionLimit)) return { ok: false, reason: 'selection_limit_out_of_range' };
  if (!isDowngradeCriterion(criterion)) return { ok: false, reason: 'unknown_criterion' };
  return { ok: true, policy: { enabled, durationMinutes, selectionLimit, criterion } };
}

/** Строка `MembraneSessionPolicy` так, как её отдаёт Prisma; читатель обязан пережить ⊥. */
export type MembraneSessionPolicyRow = { readonly [K in keyof SessionPolicy | 'binding']?: unknown };

/** Колонки политики на строке прибора (`Device.sessionPolicy*`). */
export interface DeviceSessionPolicyRow {
  readonly sessionPolicyEnabled?: unknown;
  readonly sessionPolicyDurationMinutes?: unknown;
  readonly sessionPolicySelectionLimit?: unknown;
  readonly sessionPolicyCriterion?: unknown;
}

/** Хранимое → ровно четыре поля; пустота и порча поля читаются умолчанием (сессии выключены). */
export function storedSessionPolicy(row: MembraneSessionPolicyRow | null | undefined): SessionPolicy {
  const { durationMinutes, selectionLimit, criterion } = row ?? {};
  return {
    enabled: row?.enabled === true,
    durationMinutes: inBounds(durationMinutes, SESSION_POLICY_BOUNDS.durationMinutes) ? durationMinutes : DEFAULTS.durationMinutes,
    selectionLimit: inBounds(selectionLimit, SESSION_POLICY_BOUNDS.selectionLimit) ? selectionLimit : DEFAULTS.selectionLimit,
    criterion: isDowngradeCriterion(criterion) ? criterion : DEFAULTS.criterion,
  };
}

/** Собственная политика прибора; прибора ещё нет (`null`) — умолчания. */
export function deviceSessionPolicy(device: DeviceSessionPolicyRow | null | undefined): SessionPolicy {
  return storedSessionPolicy({
    enabled: device?.sessionPolicyEnabled,
    durationMinutes: device?.sessionPolicyDurationMinutes,
    selectionLimit: device?.sessionPolicySelectionLimit,
    criterion: device?.sessionPolicyCriterion,
  });
}

/**
 * ПРАВИЛО (вердикт M1, зеркало `explainDevicePolicy` буфера): эффективная = binding ? membrane : device.
 * Нет строки мембраны ≡ привязка снята. Строка прибора привязкой не перезаписывается, поэтому снятие
 * привязки ВОЗВРАЩАЕТ прибору его настройки. `subject` — чья строка действует.
 */
export function explainDeviceSessionPolicy(input: {
  readonly membrane: MembraneSessionPolicyRow | null | undefined;
  readonly device: DeviceSessionPolicyRow | null | undefined;
}): { readonly policy: SessionPolicy; readonly subject: 'membrane' | 'device' } {
  return input.membrane?.binding === true
    ? { policy: storedSessionPolicy(input.membrane), subject: 'membrane' }
    : { policy: deviceSessionPolicy(input.device), subject: 'device' };
}
