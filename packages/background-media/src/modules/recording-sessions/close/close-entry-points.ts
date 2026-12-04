/**
 * Точка входа закрытия для тика (#2736 m2). Тик зовёт функцию, а не класс: исполнитель закрытия зависит от
 * службы жизненного цикла (`claimCloseJob`), и обратная зависимость через DI дала бы круг модулей. Состояния сессий здесь нет.
 * Не привязан (юнит-тест службы, модуль не поднят) — пустой ответ: счётчики тика не меняются.
 * Шаги идут в порядке фаз задания; новая фаза добавляет своё имя в `STEP_ORDER` и привязывается `bindCloseStep` (r1a).
 */
type TickStep = (now: Date) => Promise<Record<string, number>>;

/** Фаза после кольца (M4 К4): перенос отобранного. Исполнителя пока нет — имя стоит в порядке, шаг не зовётся. */
export const CLOSE_PHASE_MOVE = 'move';
const STEP_ORDER = ['select', 'ring_plan', 'folder', 'ring', CLOSE_PHASE_MOVE, 'delete', 'delete_files', 'verify'] as const;
const steps = new Map<(typeof STEP_ORDER)[number], TickStep>();
export const bindCloseStep = (phase: (typeof STEP_ORDER)[number], step: TickStep | null): void => void (step ? steps.set(phase, step) : steps.delete(phase));
/** Привязан ли исполнитель фазы: кольцо без исполнителя следующей фазы не удаляет ничего. */
export const hasCloseStep = (phase: (typeof STEP_ORDER)[number]): boolean => steps.has(phase);
export const bindCloseRunner = (step: TickStep | null): void => bindCloseStep('select', step);

export const runPendingCloseJobs = async (now: Date): Promise<Record<string, number>> => {
  const report: Record<string, number> = {};
  for (const phase of STEP_ORDER) Object.assign(report, await steps.get(phase)?.(now));
  return report;
};
