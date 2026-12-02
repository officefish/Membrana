/**
 * Пусковик тика сессий записи (#2736 m1; M3 П1; ADR-0032 Р2 — media будит только office).
 *
 * Раз в минуту `POST {MEDIA_API_URL}/v1/internal/recording-sessions/tick` без тела: время берёт media.
 * `RECORDING_SESSIONS_TICK_ENABLED` выключен (умолчание) — ПОЛНАЯ тишина: ни запроса, ни строки в лог.
 * Наложения нет: пока прежний тик в полёте, новый пропускается. Потолок вызова 30 с. Отказ или таймаут
 * media — одна строка в лог и выход; повторов внутри тика нет, следующая минута пробует снова.
 * Адрес и ключ — пара `MEDIA_API_URL`/`MEDIA_API_TOKEN` уборки архива (`resolveMediaPair`); токен — только
 * заголовком, в лог и исходы не попадает.
 */
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { APP_CONFIG } from '../../config/config.tokens';
import type { AppConfig } from '../../config/env.schema';
import { proxyAwareFetch, proxyUrlFrom } from '../../lib/proxy-fetch';
import { resolveMediaPair, sanitizeNetworkDetail, type SweepFetch } from '../cold-archive-sweep/cold-archive-sweep.client';

export const TICK_CRON = '* * * * *';
export const TICK_PATH = '/v1/internal/recording-sessions/tick';
export const TICK_TIMEOUT_MS = 30_000;
export const RECORDING_SESSIONS_TICK_FETCH = 'RECORDING_SESSIONS_TICK_FETCH';

/** Исход тика: `disabled` и `overlap` — без вызова media; `ok` несёт счётчики media как есть. */
export type TickOutcome =
  | { readonly kind: 'disabled' | 'overlap' | 'media-not-configured' }
  | { readonly kind: 'ok'; readonly report: Record<string, unknown> }
  | { readonly kind: 'media-unreachable'; readonly detail: string }
  | { readonly kind: 'media-rejected'; readonly status: number };

@Injectable()
export class RecordingSessionsTickScheduler {
  private readonly logger = new Logger(RecordingSessionsTickScheduler.name);
  private readonly fetchImpl: SweepFetch;
  private inFlight = false;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() @Inject(RECORDING_SESSIONS_TICK_FETCH) fetchImpl?: SweepFetch,
  ) {
    this.fetchImpl = fetchImpl ?? ((url, init) => proxyAwareFetch(url, init, proxyUrlFrom(this.config)) as unknown as ReturnType<SweepFetch>);
  }

  @Cron(TICK_CRON, { name: 'recording-sessions-tick', timeZone: 'UTC' })
  async tick(): Promise<TickOutcome> {
    if (!this.config.RECORDING_SESSIONS_TICK_ENABLED) return { kind: 'disabled' };
    if (this.inFlight) return { kind: 'overlap' };
    this.inFlight = true;
    try {
      const outcome = await this.callMedia();
      if (outcome.kind !== 'ok') this.logger.warn(outcome, 'recording-sessions tick: media did not answer ok — next minute retries');
      return outcome;
    } finally {
      this.inFlight = false;
    }
  }

  /** Один вызов двери; исключений наружу нет — cron падать не должен. */
  private async callMedia(): Promise<TickOutcome> {
    const pair = resolveMediaPair(this.config);
    if (!pair.ok) return { kind: 'media-not-configured' };
    try {
      const res = await this.fetchImpl(`${pair.baseUrl}${TICK_PATH}`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'X-Membrana-Token': pair.token },
        signal: AbortSignal.timeout(TICK_TIMEOUT_MS),
      });
      if (res.status < 200 || res.status >= 300) return { kind: 'media-rejected', status: res.status };
      return { kind: 'ok', report: JSON.parse(await res.text()) as Record<string, unknown> };
    } catch (error) {
      return { kind: 'media-unreachable', detail: sanitizeNetworkDetail(error) };
    }
  }
}
