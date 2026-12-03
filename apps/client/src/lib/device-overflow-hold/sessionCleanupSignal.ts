/**
 * Читатель признака «очистка сессии завершена» (спринт recording-sessions, блок c1; M3 П7).
 *
 * Сервер записей кладёт в корень `GET /quota` поле
 * `sessionCleanup: { seq, sessionId, confirmedAt } | null`; `seq` растёт на каждое
 * ПОДТВЕРЖДЁННОЕ освобождение буфера. Прибор снимает удержание по росту `seq` — то есть по
 * событию очистки, а не по появлению места (канон #2308: авто-возобновления нет). Поэтому вход
 * решения — номер, сохранённый номер и причина эпизода; занятых и свободных байт в нём НЕТ.
 */
import { BUFFER_OVERFLOW_REASONS } from '@membrana/plugin-contracts';

import type { DeviceOverflowHold } from './types';

/**
 * Свой ключ, НЕ ключ эпизода: стор эпизода на `release` удаляет свой ключ целиком
 * (`createLocalStorageOverflowHoldStore().save(null)` → `removeItem`), и номер, лежи он там,
 * стирался бы каждым снятием — после рестарта тот же `seq` снял бы удержание второй раз.
 */
export const SESSION_CLEANUP_SEQ_STORE_KEY = 'membrana.device-overflow-hold.session-cleanup-seq.v1';

export interface SessionCleanupSignal {
  readonly seq: number;
  readonly sessionId: string;
  readonly confirmedAt: string;
}

/** Разбор поля из сырого корня `/quota` (разобранный JSON). Любая порча формы — `null`. */
export function parseSessionCleanupSignal(quotaBody: unknown): SessionCleanupSignal | null {
  if (quotaBody === null || typeof quotaBody !== 'object') return null;
  const raw = (quotaBody as { sessionCleanup?: unknown }).sessionCleanup;
  if (raw === null || typeof raw !== 'object') return null;
  const { seq, sessionId, confirmedAt } = raw as Record<string, unknown>;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return null;
  if (typeof sessionId !== 'string' || sessionId.length === 0) return null;
  if (typeof confirmedAt !== 'string' || confirmedAt.length === 0) return null;
  return { seq, sessionId, confirmedAt };
}

/** `remember` — только запомнить номер; `anomaly` — номер меньше сохранённого: ничего не трогать. */
export type SessionCleanupDecision = 'ignore' | 'remember' | 'release' | 'anomaly';

export interface SessionCleanupDecisionInput {
  readonly signal: SessionCleanupSignal | null;
  /** `null` — номера на приборе ещё нет (первое чтение либо хранилище очищено). */
  readonly lastSeenSeq: number | null;
  /** Причина текущего эпизода удержания; `null` — удержания нет. */
  readonly holdReason: string | null;
}

export function decideSessionCleanup(input: SessionCleanupDecisionInput): SessionCleanupDecision {
  const { signal, lastSeenSeq, holdReason } = input;
  if (signal === null) return 'ignore';
  if (lastSeenSeq === null) return 'remember';
  if (signal.seq === lastSeenSeq) return 'ignore';
  if (signal.seq < lastSeenSeq) return 'anomaly';
  return holdReason === BUFFER_OVERFLOW_REASONS.DEVICE_BUFFER_FULL ? 'release' : 'remember';
}

/**
 * Память номера сверх процесса. Как у эпизода, владелец — в ПОЛЕ значения, не в ключе (#2463):
 * номер чужой привязки читается как «номера нет», иначе после перевязки на прибор с меньшей
 * нумерацией сессий каждое чтение было бы «аномалией» и очистка не снимала бы удержание.
 */
export interface SessionCleanupSeqStore {
  load(owner: string): number | null;
  save(owner: string, seq: number): void;
}

/**
 * Хранилище недоступно (приватный режим, квота, запрет) — не повод потерять признак: без
 * запасного пути `save` молча падал бы, `load` всегда давал `null`, каждое чтение было бы
 * «первым», и удержание по признаку не снималось бы никогда. Поэтому номер всегда лежит ещё
 * и в памяти процесса; она отвечает, когда localStorage бросил или пуст.
 */
export function createLocalStorageSessionCleanupSeqStore(): SessionCleanupSeqStore {
  let inProcess: { owner: string; seq: number } | null = null;
  return {
    load(owner) {
      try {
        const raw = globalThis.localStorage?.getItem(SESSION_CLEANUP_SEQ_STORE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as { owner?: unknown; seq?: unknown } | null;
          if (!parsed || parsed.owner !== owner) return null;
          return typeof parsed.seq === 'number' && Number.isSafeInteger(parsed.seq) ? parsed.seq : null;
        }
      } catch {
        /* бросок чтения или битая запись — отвечает память процесса */
      }
      return inProcess !== null && inProcess.owner === owner ? inProcess.seq : null;
    },
    save(owner, seq) {
      inProcess = { owner, seq };
      try {
        globalThis.localStorage?.setItem(SESSION_CLEANUP_SEQ_STORE_KEY, JSON.stringify({ owner, seq }));
      } catch {
        /* нет хранилища — номер живёт в памяти процесса до его конца */
      }
    },
  };
}

export function createMemorySessionCleanupSeqStore(): SessionCleanupSeqStore {
  let value: { owner: string; seq: number } | null = null;
  return {
    load: (owner) => (value !== null && value.owner === owner ? value.seq : null),
    save: (owner, seq) => {
      value = { owner, seq };
    },
  };
}

export interface SessionCleanupReaderOptions {
  readonly hold: DeviceOverflowHold;
  readonly store: SessionCleanupSeqStore;
  /** Чей это прибор сейчас; `null` — привязка неизвестна, читатель не судит и не запоминает. */
  readonly owner: () => string | null;
  readonly warn?: (message: string) => void;
}

/** Потребитель сырого тела `/quota`: в сеть не ходит, тело ему приносит мост политики. */
export function createSessionCleanupReader(
  options: SessionCleanupReaderOptions,
): (quotaBody: unknown) => SessionCleanupDecision {
  const { hold, store } = options;
  const warn = options.warn ?? ((message: string) => console.warn(message));
  // Пара «владелец + номер»: у другого владельца та же аномалия — другое событие, слово нужно снова.
  let warned: { owner: string; seq: number } | null = null;

  return (quotaBody) => {
    const signal = parseSessionCleanupSignal(quotaBody);
    if (signal === null) return 'ignore';
    const owner = options.owner();
    if (owner === null) return 'ignore';
    const lastSeenSeq = store.load(owner);
    const holdReason = hold.getEpisode()?.reason ?? null;
    const decision = decideSessionCleanup({ signal, lastSeenSeq, holdReason });
    if (decision === 'release') {
      hold.release('cleanup');
      store.save(owner, signal.seq);
    } else if (decision === 'remember') {
      store.save(owner, signal.seq);
    } else if (decision === 'anomaly' && (warned?.owner !== owner || warned.seq !== signal.seq)) {
      // Одно слово на номер, а не на каждый цикл опроса квоты (30–60 с).
      warned = { owner, seq: signal.seq };
      warn(
        `[device-overflow-hold] sessionCleanup.seq=${signal.seq} меньше сохранённого ${String(lastSeenSeq)} ` +
          `(сессия ${signal.sessionId}): удержание не снято, сохранённый номер не изменён`,
      );
    }
    return decision;
  };
}
