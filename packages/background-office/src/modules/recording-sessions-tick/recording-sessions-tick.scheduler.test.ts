/**
 * Зубы пусковика тика сессий записи (#2736 m1). Без сети: транспорт подставной через конструктор.
 * Порча, проверенная красным: снять сторож `inFlight` → «наложение — второй тик пропущен».
 */
import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SweepFetch } from '../cold-archive-sweep/cold-archive-sweep.client';
import { RecordingSessionsTickScheduler, TICK_CRON, TICK_PATH, TICK_TIMEOUT_MS } from './recording-sessions-tick.scheduler';

// Фикстуры — слова, не hex (pre-commit gitleaks).
const MEDIA_TOKEN = 'office-to-media-tick-test-value';
const REPORT = { opened: 1, requested: 0, captured: 0, jobsCreated: 0, skipped: 0, errors: 0, skipReasons: [] };
const ok: SweepFetch = async () => ({ status: 200, text: async () => JSON.stringify(REPORT) });

function make(enabled: boolean, fetchImpl: SweepFetch = ok, mediaUrl = 'https://media.test/') {
  const fetchSpy = vi.fn(fetchImpl);
  const config = { RECORDING_SESSIONS_TICK_ENABLED: enabled, MEDIA_API_URL: mediaUrl, MEDIA_API_TOKEN: MEDIA_TOKEN, API_INTERNAL_TOKEN: 'office-internal-test-value' };
  const logs = [vi.spyOn(Logger.prototype, 'log'), vi.spyOn(Logger.prototype, 'warn'), vi.spyOn(Logger.prototype, 'error')].map((spy) => spy.mockImplementation(() => undefined));
  return { scheduler: new RecordingSessionsTickScheduler(config as never, fetchSpy), fetchSpy, logged: () => logs.flatMap((spy) => spy.mock.calls) };
}

afterEach(() => vi.restoreAllMocks());

describe('пусковик тика сессий записи', () => {
  it('флаг выключен — полная тишина: ни запроса, ни строки в лог', async () => {
    const { scheduler, fetchSpy, logged } = make(false);
    expect(await scheduler.tick()).toEqual({ kind: 'disabled' });
    expect(fetchSpy).toHaveBeenCalledTimes(0);
    expect(logged()).toEqual([]);
  });

  it('включён: один POST без тела в дверь media с токеном пары и потолком 30 с; расписание — раз в минуту', async () => {
    const { scheduler, fetchSpy, logged } = make(true);
    expect(await scheduler.tick()).toEqual({ kind: 'ok', report: REPORT });
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('https://media.test/v1/internal/recording-sessions/tick');
    expect(init).toMatchObject({ method: 'POST', headers: { 'X-Membrana-Token': MEDIA_TOKEN } });
    expect(init.body).toBeUndefined();
    expect([TICK_PATH, TICK_TIMEOUT_MS, TICK_CRON]).toEqual(['/v1/internal/recording-sessions/tick', 30_000, '* * * * *']);
    expect(Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, RecordingSessionsTickScheduler.prototype.tick)).toMatchObject({ cronTime: '* * * * *' });
    expect(logged()).toEqual([]);
  });

  it('наложение: пока тик в полёте, второй пропущен без запроса; после завершения — снова зовёт', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { scheduler, fetchSpy } = make(true, async () => (await gate, { status: 200, text: async () => '{}' }));
    const first = scheduler.tick();
    expect(await scheduler.tick()).toEqual({ kind: 'overlap' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    release();
    expect((await first).kind).toBe('ok');
    expect((await scheduler.tick()).kind).toBe('ok');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['сеть/таймаут', (async () => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.7:3010'))) as SweepFetch, 'media-unreachable'],
    ['отказ двери', (async () => ({ status: 401, text: async () => '{}' })) as SweepFetch, 'media-rejected'],
  ])('%s: одна строка в лог, без повтора и без броска; адрес и токен в лог не попадают', async (_name, fetchImpl, kind) => {
    const { scheduler, fetchSpy, logged } = make(true, fetchImpl);
    expect((await scheduler.tick()).kind).toBe(kind);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(logged()).toHaveLength(1);
    expect(JSON.stringify(logged())).not.toMatch(/10\.0\.0\.7|tick-test-value/);
    expect((await make(true, ok, '').scheduler.tick()).kind).toBe('media-not-configured');
  });
});
