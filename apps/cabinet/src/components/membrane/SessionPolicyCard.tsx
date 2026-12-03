/**
 * КАРТОЧКА «СЕССИИ ЗАПИСИ» НА СТРАНИЦЕ МЕМБРАНЫ (p2 #2736). Логика без DOM — в `sessionPolicyForm.ts`;
 * здесь рендер и вызовы. `SessionPolicyEditor` — общий носитель четырёх полей (мембрана и прибор):
 * включение выкл → вкл показывает предупреждение и до «Понимаю, включить» ничего не отправляет.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import {
  fetchMembraneSessionPolicy,
  setMembraneSessionPolicy,
  type MembraneSessionPolicyRead,
  type SessionPolicyView,
  type SetSessionPolicyOutcome,
} from '@/api/membrane';
import { CHART_LIST_CRITERIA } from '@/plugins/chart-list/chartList';

import { contextSyncText } from './bufferPolicyForm';
import {
  BINDING_NOTE,
  ENABLE_WARNING,
  SESSION_BOUNDS,
  denyAt,
  draftFromPolicy,
  isDirty,
  needsEnableConfirm,
  toPolicy,
  validateDraft,
  type SessionErrors,
  type SessionField,
  type SessionPolicyDraft,
} from './sessionPolicyForm';

export function SessionPolicyEditor({
  idPrefix,
  initial,
  initialBinding,
  onSave,
}: {
  idPrefix: string;
  initial: SessionPolicyView;
  /** Не задано — галочки привязки нет (политика прибора). */
  initialBinding?: boolean;
  onSave: (policy: SessionPolicyView, binding: boolean) => Promise<SetSessionPolicyOutcome>;
}) {
  const [saved, setSaved] = useState(() => draftFromPolicy(initial, initialBinding ?? false));
  const [draft, setDraft] = useState(saved);
  const [errors, setErrors] = useState<SessionErrors>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const mustConfirm = needsEnableConfirm(saved, draft);

  const patch = (next: Partial<SessionPolicyDraft>) => {
    setDraft((d) => ({ ...d, ...next }));
    setDone(null);
  };

  const save = async (confirmed: boolean) => {
    if (busy || (mustConfirm && !confirmed)) return;
    setDone(null); // новая попытка начинается с чистого статуса — «сохранено» не переживает отказ
    const policy = toPolicy(draft);
    setErrors(validateDraft(draft));
    if (!policy) return;
    setBusy(true);
    try {
      const outcome = await onSave(policy, draft.binding);
      if (outcome.ok) {
        const next = draftFromPolicy(outcome.sessionPolicy, outcome.binding ?? false);
        setSaved(next);
        setDraft(next);
        setDone(`Политика сессий сохранена. ${contextSyncText(outcome.contextSync)}`);
      } else {
        setErrors(denyAt(outcome.reason));
      }
    } catch (e) {
      setErrors({ form: e instanceof Error ? e.message : 'Ошибка запроса' });
    } finally {
      setBusy(false);
    }
  };

  const id = (name: string) => `${idPrefix}-session-${name}`;
  const invalid = (field: SessionField) =>
    errors[field] ? { 'aria-invalid': true, 'aria-describedby': id(`${field}-err`) } : {};
  const field = (name: Exclude<SessionField, 'form'>, label: string, control: ReactNode) => (
    <div className="form-control">
      <label htmlFor={id(name)} className="label-text text-xs">
        {label}
      </label>
      {control}
      {errors[name] ? (
        <p id={id(`${name}-err`)} className="mt-1 text-xs text-error">
          {errors[name]}
        </p>
      ) : null}
    </div>
  );
  const numberInput = (name: 'durationMinutes' | 'selectionLimit') => (
    <input
      id={id(name)}
      type="number"
      inputMode="numeric"
      step={1}
      {...SESSION_BOUNDS[name]}
      className="input input-bordered input-sm"
      value={draft[name]}
      onChange={(e) => patch({ [name]: e.target.value })}
      {...invalid(name)}
    />
  );

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save(false);
      }}
    >
      <fieldset className="grid gap-3" disabled={busy}>
        <legend className="sr-only">Политика сессии записи</legend>
        <label className="flex cursor-pointer items-center justify-between gap-3 text-sm">
          <span>Сессии записи</span>
          <input
            id={id('enabled')}
            type="checkbox"
            role="switch"
            className="toggle toggle-sm"
            checked={draft.enabled}
            aria-describedby={mustConfirm ? id('warning') : undefined}
            onChange={(e) => patch({ enabled: e.target.checked })}
          />
        </label>
        <div className="grid gap-3 sm:grid-cols-3">
          {field('durationMinutes', 'Длительность сессии, минут', numberInput('durationMinutes'))}
          {field('selectionLimit', 'Отбирать за сессию, записей', numberInput('selectionLimit'))}
          {field(
            'criterion',
            'Признак отбора',
            <select
              id={id('criterion')}
              className="select select-bordered select-sm"
              value={draft.criterion}
              onChange={(e) => patch({ criterion: e.target.value })}
              {...invalid('criterion')}
            >
              {CHART_LIST_CRITERIA.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>,
          )}
        </div>
        {initialBinding !== undefined ? (
          <label className="flex cursor-pointer items-start gap-2 text-sm">
            <input
              id={id('binding')}
              type="checkbox"
              className="checkbox checkbox-sm"
              checked={draft.binding}
              onChange={(e) => patch({ binding: e.target.checked })}
            />
            <span>
              Применить ко всем приборам
              <span className="block text-xs text-base-content/60">{BINDING_NOTE}</span>
            </span>
          </label>
        ) : null}
        {mustConfirm ? (
          <div id={id('warning')} className="alert alert-warning block text-sm" role="note">
            {/* объявляется только список фактов: кнопка в живой области не сидит */}
            <ul className="list-disc space-y-1 pl-5" aria-live="polite">
              {ENABLE_WARNING.map((fact) => (
                <li key={fact}>{fact}</li>
              ))}
            </ul>
            <button type="button" className="btn btn-sm mt-3" onClick={() => void save(true)}>
              Понимаю, включить
            </button>
          </div>
        ) : null}
        {errors.form ? (
          <div className="alert alert-error py-2 text-sm" role="alert">
            <span>{errors.form}</span>
          </div>
        ) : null}
        {done ? (
          <p className="text-xs text-success" role="status">
            {done}
          </p>
        ) : null}
        <div>
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={mustConfirm || !isDirty(draft, saved)}
            aria-describedby={mustConfirm ? id('warning') : undefined}
          >
            {busy ? <span className="loading loading-spinner loading-xs" /> : 'Сохранить'}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

export function SessionPolicyCard({
  reader = fetchMembraneSessionPolicy,
  writer = setMembraneSessionPolicy,
}: {
  reader?: typeof fetchMembraneSessionPolicy;
  writer?: typeof setMembraneSessionPolicy;
}) {
  const [view, setView] = useState<MembraneSessionPolicyRead | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** Номер чтения: ответ пишется в состояние, только если после него не началось новое и карточка жива. */
  const readSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++readSeq.current;
    setError(null);
    try {
      const next = await reader();
      if (seq === readSeq.current) setView(next);
    } catch (e) {
      if (seq === readSeq.current) setError(e instanceof Error ? e.message : 'Политика сессий недоступна');
    }
  }, [reader]);

  useEffect(() => {
    void load();
    return () => {
      readSeq.current += 1;
    };
  }, [load]);

  return (
    <div id="session-policy" className="card bg-base-200">
      <div className="card-body">
        <h2 className="card-title text-lg">Сессии записи</h2>
        <p className="text-sm text-base-content/70">
          Прибор пишет сессиями заданной длины. В конце каждой сервер отбирает записи для баз звуков, остаток буфера
          удаляется. По умолчанию сессии выключены.
        </p>
        <div className="mt-2 min-h-64 rounded-lg bg-base-100 p-4">
          {error ? (
            <div className="alert alert-error py-2 text-sm" role="alert">
              <span>Не удалось прочитать политику сессий: {error}</span>
              <button type="button" className="btn btn-sm" onClick={() => void load()}>
                Повторить
              </button>
            </div>
          ) : view ? (
            <>
              {view.isDefault ? (
                <p className="mb-3 text-xs text-base-content/60">Политика ещё не задавалась — показаны значения по умолчанию.</p>
              ) : null}
              <SessionPolicyEditor idPrefix="membrane" initial={view.sessionPolicy} initialBinding={view.binding} onSave={writer} />
            </>
          ) : (
            <div className="skeleton h-56 w-full" aria-busy="true" aria-label="Загрузка политики сессий" />
          )}
        </div>
      </div>
    </div>
  );
}
