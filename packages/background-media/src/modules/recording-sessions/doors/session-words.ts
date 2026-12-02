/**
 * Словарь сессии записи для человека (#2736 блок m3; M3 П10). Чистая таблица: ни базы, ни часов. Коды машины —
 * чужие словари (жизненный цикл, закрытие, схема); полнота по построению: `Record<код, string>` не соберётся без
 * фразы. Строки `idle` у машины не бывает, фразы у неё нет. Неизвестный код дверь не роняет: нейтральная фраза и отчёт.
 */
import { RecordingSessionState } from '../../../prisma/client';
import { CLOSE_REASON_DEVICE_BUFFER_FULL } from '../close/buffer-full-close';
import { PAUSE_CLOSE_FAILED, PAUSE_LIVE_OFF } from '../close/recording-session-close.runner';
import type { SelectionMode } from '../close/session-close-plan';
import { PAUSE_AWAITING_RELEASE, type CloseRequestReason } from '../lifecycle/recording-session-lifecycle.service';
export type SessionState = Exclude<RecordingSessionState, 'idle'>;
export const SESSION_STATES = Object.values(RecordingSessionState).filter((s): s is SessionState => s !== 'idle');
/** Пауза «нет места» названа замыслом (П10); пока ничего не переносится, машина её не ставит. */
export const PAUSE_NO_SPACE = 'no_space';
export const PAUSE_REASONS = [PAUSE_AWAITING_RELEASE, PAUSE_LIVE_OFF, PAUSE_CLOSE_FAILED, PAUSE_NO_SPACE] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];
export type CloseReason = CloseRequestReason | typeof CLOSE_REASON_DEVICE_BUFFER_FULL;

export const STATE_WORDS: Record<SessionState, string> = {
  running: 'Сессия записи идёт.',
  closed: 'Сессия завершена: отобранные записи в библиотеке, буфер освобождён.',
  closed_early: 'Сессия завершена раньше срока{reason}. Записи не потеряны: отобранные — в библиотеке, буфер освобождён.',
  pause: 'Сессия приостановлена.', // только когда причина паузы неизвестна
};

export const PAUSE_WORDS: Record<PauseReason, string> = {
  awaiting_release: 'Сессия закончилась, идёт отбор записей и подготовка очистки буфера. Ничего делать не нужно.',
  live_off: 'Пробный режим: отбор посчитан и записан, но ничего не перенесено и не удалено. Чтобы сессии заработали по-настоящему, должно быть включено боевое удаление.',
  close_failed: 'Завершить сессию не удалось после нескольких попыток. Нажмите «Повторить».',
  no_space: 'В библиотеке не хватило места для отобранных записей. Освободите место или удалите непоместившиеся, затем нажмите «Повторить».',
};

export const CLOSE_REASON_WORDS: Record<CloseReason, string> = {
  duration: 'истёк срок сессии',
  policy_disabled: 'сессии выключены в настройках',
  policy_changed: 'настройки сессии изменились',
  device_buffer_full: 'буфер прибора заполнился',
};

export const SELECTION_WORDS: Record<SelectionMode, string> = {
  measured: 'Записи отобраны по выбранному признаку.',
  unmeasured: 'Замер звука не удался, поэтому взяты последние записи, а не лучшие.',
};
export const NO_SESSION_WORDS = { disabled: 'Сессии записи выключены.', enabled: 'Сессии включены, первая ещё не открыта.' } as const;
export const NEUTRAL_WORDS = 'Состояние сессии уточняется.';
export const RESOLVE_WORDS = {
  restarted: 'Повтор запущен: завершение сессии начнётся заново в ближайшую минуту.',
  backoff_cleared: 'Ожидание снято: следующая попытка — в ближайшую минуту.',
  unknown_session: 'У этого прибора такой сессии нет.',
  wrong_state: 'Сейчас повторять нечего: сессия не ждёт повтора.',
  action_not_applicable: 'Сейчас удалять нечего: пробный режим ничего не переносит и не удаляет.',
  invalid_action: 'Неизвестное действие. Доступны «Повторить» и «Удалить непоместившиеся».',
} as const;
export interface SessionCodes { state: string; pauseReason?: string | null; closeReason?: string | null; selectionMode?: string | null }
/** Фраза по кодам сессии; `unknown` — коды без фразы (`вид:код`), их дверь пишет в журнал. */
export function describeSession(s: SessionCodes): { message: string; unknown: string[] } {
  const unknown: string[] = [];
  const word = (table: Record<string, string>, kind: string, code: string | null | undefined): string | undefined => {
    if (code != null && Object.hasOwn(table, code)) return table[code];
    unknown.push(`${kind}:${code ?? ''}`);
    return undefined;
  };
  let main = word(STATE_WORDS, 'state', s.state);
  if (s.state === 'pause') main = word(PAUSE_WORDS, 'pauseReason', s.pauseReason) ?? main;
  if (s.state === 'closed_early') {
    const why = word(CLOSE_REASON_WORDS, 'closeReason', s.closeReason);
    main = main?.replace('{reason}', why ? `: ${why}` : '');
  }
  const mode = s.selectionMode == null ? undefined : word(SELECTION_WORDS, 'selectionMode', s.selectionMode);
  return { message: [main ?? NEUTRAL_WORDS, mode].filter(Boolean).join(' '), unknown };
}
