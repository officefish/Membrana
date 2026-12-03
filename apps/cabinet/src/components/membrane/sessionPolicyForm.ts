/**
 * ЧИСТАЯ ЛОГИКА ФОРМЫ ПОЛИТИКИ СЕССИИ ЗАПИСИ (p2 #2736). Всё, что проверяется без DOM: черновик,
 * границы (зеркало `SESSION_POLICY_BOUNDS` сервера — судит сервер, здесь только ранний отказ),
 * место и текст каждого отказа, «изменено ли», и правило подтверждения включения.
 */
import type { SessionPolicyView } from '@/api/membrane';
import { CHART_LIST_CRITERIA } from '@/plugins/chart-list/chartList';

export const SESSION_BOUNDS = { durationMinutes: { min: 30, max: 600 }, selectionLimit: { min: 1, max: 10000 } } as const;

/** Решения владельца 21.11: три факта, которые человек видит ДО включения сессий. */
export const ENABLE_WARNING = [
  'Включение сессий даёт разрешение на удаление остатка буфера после каждой сессии.',
  'Записи, которые лежат в буфере сейчас, будут удалены с первой сессией — кроме помеченных «хранить» и размеченных: они уйдут в библиотеку.',
  'Сейчас сервер работает в пробном режиме: он только считает отбор и ничего не переносит и не удаляет, пока владелец сервера не включит настоящий режим.',
] as const;

export const BINDING_NOTE =
  'пока включено, у приборов действует эта политика; их собственные настройки сохраняются и вернутся при снятии';

export interface SessionPolicyDraft {
  enabled: boolean;
  durationMinutes: string;
  selectionLimit: string;
  criterion: string;
  binding: boolean;
}

export type SessionField = 'durationMinutes' | 'selectionLimit' | 'criterion' | 'form';
export type SessionErrors = Partial<Record<SessionField, string>>;

export function draftFromPolicy(policy: SessionPolicyView, binding = false): SessionPolicyDraft {
  return { ...policy, durationMinutes: String(policy.durationMinutes), selectionLimit: String(policy.selectionLimit), binding };
}

const FIELD_TEXT = {
  durationMinutes: 'Длительность — целое число от 30 до 600 минут',
  selectionLimit: 'Число записей — целое от 1 до 10000',
  criterion: 'Такого признака отбора нет — обновите страницу',
} as const;

const inBounds = (raw: string, { min, max }: { min: number; max: number }): boolean =>
  /^\d+$/.test(raw.trim()) && Number(raw) >= min && Number(raw) <= max;

/** Ранний отказ у поля — те же границы и те же слова, что при отказе сервера. */
export function validateDraft(draft: SessionPolicyDraft): SessionErrors {
  const errors: SessionErrors = {};
  if (!inBounds(draft.durationMinutes, SESSION_BOUNDS.durationMinutes)) errors.durationMinutes = FIELD_TEXT.durationMinutes;
  if (!inBounds(draft.selectionLimit, SESSION_BOUNDS.selectionLimit)) errors.selectionLimit = FIELD_TEXT.selectionLimit;
  if (!CHART_LIST_CRITERIA.some((c) => c.id === draft.criterion)) errors.criterion = FIELD_TEXT.criterion;
  return errors;
}

/** Что уезжает на сервер; черновик с ошибкой не собирается вовсе. */
export function toPolicy(draft: SessionPolicyDraft): SessionPolicyView | null {
  if (Object.keys(validateDraft(draft)).length > 0) return null;
  return {
    enabled: draft.enabled,
    durationMinutes: Number(draft.durationMinutes),
    selectionLimit: Number(draft.selectionLimit),
    criterion: draft.criterion,
  };
}

const DENY = new Map<string, SessionErrors>([
  ['duration_out_of_range', { durationMinutes: FIELD_TEXT.durationMinutes }],
  ['selection_limit_out_of_range', { selectionLimit: FIELD_TEXT.selectionLimit }],
  ['unknown_criterion', { criterion: FIELD_TEXT.criterion }],
  ['enabled_invalid', { form: 'Сервер не принял состояние переключателя — обновите страницу' }],
  ['binding_invalid', { form: 'Сервер не принял галочку «Применить ко всем приборам» — обновите страницу' }],
  ['binding_active', { form: 'Пока стоит «Применить ко всем приборам», у прибора действует общая политика мембраны' }],
  ['node_not_paired', { form: 'Прибор ещё не связан — настройки сессий появятся после связки' }],
]);

/** Куда и какими словами ложится отказ сервера; неизвестная причина называется кодом, не молчит. */
export function denyAt(reason: string): SessionErrors {
  return DENY.get(reason) ?? { form: `Неизвестная причина отказа: ${reason}` };
}

/** Сравнение — по сырым строкам полей: «240 » против «240» считается правкой, хотя проверка границ пробелы срезает. */
export function isDirty(draft: SessionPolicyDraft, saved: SessionPolicyDraft): boolean {
  return (Object.keys(saved) as (keyof SessionPolicyDraft)[]).some((key) => draft[key] !== saved[key]);
}

/** Подтверждение нужно ровно на переходе выкл → вкл; правка включённой и выключение — без него. */
export function needsEnableConfirm(saved: SessionPolicyDraft, draft: SessionPolicyDraft): boolean {
  return !saved.enabled && draft.enabled;
}

/** Действующая политика словами — для места, где полей нет (прибор под общей политикой мембраны). */
export function describeSessionPolicy(policy: SessionPolicyView): string {
  if (!policy.enabled) return 'Сессии выключены';
  const criterion = CHART_LIST_CRITERIA.find((c) => c.id === policy.criterion)?.label ?? policy.criterion;
  return `Сессии включены: ${policy.durationMinutes} минут, отбор ${policy.selectionLimit} записей, признак — ${criterion}`;
}
