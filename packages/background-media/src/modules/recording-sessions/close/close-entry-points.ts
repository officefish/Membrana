/**
 * Точка входа закрытия для тика (#2736 m2). Тик зовёт функцию, а не класс: исполнитель закрытия зависит от
 * службы жизненного цикла (`claimCloseJob`), и обратная зависимость через DI дала бы круг модулей. Состояния сессий здесь нет.
 * Не привязан (юнит-тест службы, модуль не поднят) — пустой ответ: счётчики тика не меняются.
 */
type TickStep = (now: Date) => Promise<Record<string, number>>;

let closeRunner: TickStep | null = null;
export const bindCloseRunner = (step: TickStep | null): void => void (closeRunner = step);

export const runPendingCloseJobs = async (now: Date): Promise<Record<string, number>> => (closeRunner ? closeRunner(now) : {});
