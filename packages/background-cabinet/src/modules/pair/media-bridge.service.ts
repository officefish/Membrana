import { ReadableStream as WebReadableStream } from 'node:stream/web';

import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import type { AppConfig } from '../../config/env.schema';
import { APP_CONFIG } from '../../config/config.tokens';
import type { BufferPolicy } from '../membrane/buffer-policy';
import type { SessionPolicy } from '../membrane/session-policy';
import { headersForBody } from './request-headers';

export interface MediaMembraneContext {
  membraneId: string;
  tariffContractVersion?: number;
  userStorageQuotaBytes: string | number;
  bufferQuotaBytes: string | number;
  datasetCatalogId: string;
  maxUserWorkspaces?: number;
  /**
   * Эффективная политика переполнения прибора (#2308, M1) — едет в том же контексте, что
   * квоты: второго класса разноски нет. Считается origin'ом (`effectiveDevicePolicy`),
   * гейт параметров сервер записей проверяет ещё раз сам.
   */
  bufferPolicy?: BufferPolicy;
  /** ADR-0033 Р1: возобновлять сценарий доски при старте Студии — признак прибора, тем же контекстом. */
  scenarioAutoResume?: boolean;
  /** p1 #2736: действующая политика сессии прибора — одним вложенным объектом, без `binding`. */
  sessionPolicy?: SessionPolicy;
}

/**
 * Отказ сервера записей по гейту параметров (`200 { ok:false, reason }`, конвенция 12.08).
 * Отдельный класс, чтобы разноска считала его как «не доехало», а не как транспортную ошибку
 * с текстом — и чтобы журнал называл ПРИЧИНУ, а не HTTP-код.
 */
export class MediaContextRefusedError extends Error {
  constructor(readonly reason: string) {
    super(`Media membrane context sync refused: ${reason}`);
    this.name = 'MediaContextRefusedError';
  }
}

export interface MediaDeviceRegistration {
  id: string;
  name: string;
  kind: string;
  createdAt: string;
  clientKey: {
    keyId: string;
    raw: string;
    createdAt: string;
    rotatedFrom: string | null;
  };
}

export interface MediaQuotaBucket {
  usedBytes: number;
  limitBytes: number;
  backend: 'server';
}

export interface MediaQuotaResponse {
  tariffContractVersion: number;
  userStorage: MediaQuotaBucket;
  buffer: MediaQuotaBucket;
  dataset: { catalogId: string; sampleCount: number };
  userWorkspaces?: { used: number; limit: number; backend: 'server' };
}

export interface MediaCollectionSummary {
  id: string;
  name: string;
  kind: string;
  createdAt: string;
  updatedAt: string;
  systemKey?: string;
  sampleCount: number;
}

export interface MediaSampleSummary {
  id: string;
  collectionId: string;
  title: string;
  class: string;
  label: string;
  source: string;
  durationSec: number;
  sampleRate: number;
  channels: 1 | 2;
  createdAt: string;
  storageRef: string;
  notes?: string;
  sizeBytes: number;
}

export interface MediaPaginatedSamples {
  items: MediaSampleSummary[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

/** Двери архива понижения media (#2587 b3b, #2619); `batchId` в пути — уже закодирован зовущим. */
export type DowngradeArchiveDoor = 'preview' | 'freeze' | 'batches' | `batches/${string}/restore`;

/**
 * Ответ «есть ли у прибора замороженный архив» (#2632 g8a, тезис Т3 шторма 08.10).
 *
 * `frozen: false` — блокировки нет: у прибора нет партий в состоянии `frozen` ИЛИ media прибора
 * не знает (404). `frozen: true` несёт ближайший срок удаления — им кабинет объясняет отказ
 * («удаление станет возможно после …»). Партия, чей срок уже прошёл, но которую уборка ещё не
 * снесла, — по-прежнему архив: блокирует, пока не стала `deleted`.
 */
export type FrozenArchiveStatus =
  | { readonly frozen: false }
  | { readonly frozen: true; readonly batchCount: number; readonly nearestExpiresAt: string };

@Injectable()
export class MediaBridgeService {
  private readonly logger = new Logger(MediaBridgeService.name);

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private mediaHeaders(catalogAdmin = false): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'X-Membrana-Token': this.config.MEDIA_API_TOKEN,
      ...(catalogAdmin ? { 'X-Membrana-Catalog-Admin': '1' } : {}),
    };
  }

  private mediaBase(): string {
    return this.config.MEDIA_API_URL.replace(/\/$/, '');
  }

  /**
   * Заказать прогон плагина на коллекции устройства. Заведено спринтом `chart-list-plugin`.
   *
   * ЗДЕСЬ, А НЕ ВТОРЫМ КЛИЕНТОМ. У кабинета один разговор с media, и заводить рядом второй
   * значило бы удвоить заголовки, базу и разбор отказов — и удвоить голый `fetch` в серверной
   * зоне, чего прямо не велит зуб сети. Порт чарт-листа зовёт этот вход, а транспорта не держит.
   */
  async requestPluginRun(
    deviceId: string,
    collectionId: string,
    pluginId: string,
    body: unknown,
  ): Promise<Response> {
    const path =
      `/v1/devices/${encodeURIComponent(deviceId)}/collections/${encodeURIComponent(collectionId)}` +
      `/plugins/${encodeURIComponent(pluginId)}/request`;
    return this.mediaFetch(path, {
      method: 'POST',
      headers: this.mediaHeaders(),
      body: JSON.stringify(body),
    });
  }

  /**
   * Приказ двери архива понижения media (`POST /v1/devices/:id/downgrade-archive/{preview|freeze}`,
   * #2587 b4b; ADR-0031). Тот же разговор с media, что у прогона плагина: порт
   * `MediaDowngradeArchiveClient` разбирает две формы ответа сам, а транспорта не держит — голый
   * `fetch` второго клиента не видел бы `HTTPS_PROXY` и занял бы слот закрытого бюджета зуба сети.
   *
   * #2619: те же двери отдают список партий (`GET batches`, без тела) и возврат партии
   * (`POST batches/:batchId/restore`, без тела) — вход один, метод следует из двери.
   *
   * @returns сырой ответ media; недоступность сети — `ServiceUnavailableException` из `mediaFetch`.
   */
  async requestDowngradeArchive(deviceId: string, door: DowngradeArchiveDoor, body?: unknown): Promise<Response> {
    const path = `/v1/devices/${encodeURIComponent(deviceId)}/downgrade-archive/${door}`;
    if (door === 'batches') return this.mediaFetch(path, { method: 'GET', headers: this.mediaHeaders() });
    return this.mediaFetch(path, {
      method: 'POST',
      headers: this.mediaHeaders(),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  /**
   * Есть ли у прибора замороженный архив понижения (#2632 g8a; ADR-0031, Т3).
   *
   * Читает существующую дверь `GET /v1/devices/:id/downgrade-archive/batches` — своей двери
   * «есть ли архив» у media нет и для этого вопроса не нужно.
   *
   * ОТКАЗ ЗАКРЫТЫЙ (fail-closed). Ответ «архива нет» разрешает необратимое — удаление прибора,
   * после которого архив теряет хозяина. Поэтому «нет» говорится ровно в двух случаях: media
   * ответила списком без `frozen`-партий, или media прибора не знает (404 — архиву негде быть).
   * Сеть, 5xx, 401/403 и непонятное тело — `ServiceUnavailableException`: «не знаю» ≠ «нет».
   */
  async hasFrozenArchive(deviceId: string): Promise<FrozenArchiveStatus> {
    const res = await this.requestDowngradeArchive(deviceId, 'batches');
    if (res.status === 404) return { frozen: false };
    await this.assertOk(res, 'Media downgrade-archive batches');
    const body = (await res.json().catch(() => null)) as { batches?: unknown } | null;
    if (!body || !Array.isArray(body.batches)) {
      throw new ServiceUnavailableException('Media downgrade-archive batches: unreadable response');
    }
    let batchCount = 0;
    let nearest: number | null = null;
    for (const raw of body.batches as unknown[]) {
      const batch = raw as { state?: unknown; expiresAt?: unknown } | null;
      if (!batch || batch.state !== 'frozen') continue;
      const at = typeof batch.expiresAt === 'string' ? Date.parse(batch.expiresAt) : Number.NaN;
      // Партия frozen без читаемого срока — всё равно архив; объяснить срок нечем, значит отказ.
      if (Number.isNaN(at)) {
        throw new ServiceUnavailableException('Media downgrade-archive batches: frozen batch without expiresAt');
      }
      batchCount += 1;
      nearest = nearest === null ? at : Math.min(nearest, at);
    }
    if (nearest === null) return { frozen: false };
    return { frozen: true, batchCount, nearestExpiresAt: new Date(nearest).toISOString() };
  }

  /**
   * Единственный выход моста наружу — и потому единственное место, где чинится класс #2287.
   *
   * `mediaHeaders()` ставит `Content-Type` безусловно, и это удобно: звать его с телом и без
   * тела можно одинаково. Поэтому правило «нет тела → нет объявления типа тела» применяется
   * ЗДЕСЬ, а не у каждого зовущего: без тела у моста ходят ШЕСТЬ вызовов, и договорённость,
   * которую надо помнить на каждой новой ручке, — не носитель, а обещание.
   */
  private async mediaFetch(path: string, init: RequestInit): Promise<Response> {
    const request: RequestInit = { ...init, headers: headersForBody(init.headers, init.body) };
    try {
      return await fetch(`${this.mediaBase()}${path}`, request);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'fetch failed';
      throw new ServiceUnavailableException(`Media server unreachable: ${msg}`);
    }
  }

  /**
   * Пересылка ручки библиотеки прибора для прокси кабинета (`media-proxy`): браузер ходит в
   * библиотеку через кабинет, а служебный ключ остаётся здесь — в единственном выходе моста наружу.
   *
   * `target` — путь относительно `/v1/devices/:deviceId`, уже сверенный с закрытым списком
   * (`media-proxy-routes.ts`); `headers` — без служебного ключа: его ставит этот метод последним,
   * поверх любого одноимённого. Поток тела (multipart) едет как есть (`duplex: 'half'`).
   *
   * @returns сырой ответ media; недоступность сети — `ServiceUnavailableException` из `mediaFetch`.
   */
  async forwardDeviceRequest(
    deviceId: string,
    target: string,
    init: { readonly method: string; readonly headers: Record<string, string>; readonly body?: NonNullable<RequestInit['body']> },
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers)) {
      if (k.toLowerCase() !== 'x-membrana-token') headers[k] = v;
    }
    headers['X-Membrana-Token'] = this.config.MEDIA_API_TOKEN;
    const request: RequestInit & { duplex?: 'half' } = { method: init.method, headers };
    if (init.body !== undefined) {
      request.body = init.body;
      if (init.body instanceof WebReadableStream) request.duplex = 'half';
    }
    return this.mediaFetch(`/v1/devices/${encodeURIComponent(deviceId)}${target}`, request);
  }

  private async assertOk(res: Response, action: string): Promise<void> {
    if (res.ok) return;
    const detail = await res.text().catch(() => res.statusText);
    throw new ServiceUnavailableException(`${action} failed (${res.status}): ${detail}`);
  }

  async registerDevice(
    name: string,
    membrane?: MediaMembraneContext,
  ): Promise<MediaDeviceRegistration> {
    const res = await this.mediaFetch('/v1/devices', {
      method: 'POST',
      headers: this.mediaHeaders(),
      body: JSON.stringify({
        name,
        kind: 'other',
        ...(membrane ? { membrane } : {}),
      }),
    });
    await this.assertOk(res, 'Media server registration');
    return (await res.json()) as MediaDeviceRegistration;
  }

  async issueClientKey(deviceId: string): Promise<MediaDeviceRegistration['clientKey']> {
    const res = await this.mediaFetch(`/v1/devices/${deviceId}/client-key`, {
      method: 'POST',
      headers: this.mediaHeaders(),
    });
    await this.assertOk(res, 'Media client key issue');
    return (await res.json()) as MediaDeviceRegistration['clientKey'];
  }

  async revokeClientKey(deviceId: string): Promise<void> {
    const res = await this.mediaFetch(`/v1/devices/${deviceId}/client-key`, {
      method: 'DELETE',
      headers: this.mediaHeaders(),
    });
    await this.assertOk(res, 'Media client key revoke');
  }

  /**
   * ТЕЛО ЧИТАЕТСЯ, А НЕ ТОЛЬКО `res.ok` (#2308). Сервер записей отвечает на отвергнутую политику
   * доменным `200 { ok:false, reason }`; смотреть лишь на статус значило бы засчитать отказ как
   * «обновлено» и показать оператору счёт, который лжёт в успокаивающую сторону.
   */
  async syncMembraneContext(deviceId: string, membrane: MediaMembraneContext): Promise<void> {
    const res = await this.mediaFetch(`/v1/devices/${deviceId}/membrane`, {
      method: 'PATCH',
      headers: this.mediaHeaders(),
      body: JSON.stringify({ membrane }),
    });
    await this.assertOk(res, 'Media membrane context sync');
    const body = (await res.json().catch(() => null)) as { ok?: unknown; reason?: unknown } | null;
    if (body && body.ok === false) {
      throw new MediaContextRefusedError(typeof body.reason === 'string' ? body.reason : 'unknown');
    }
  }

  /** Best-effort; pairing must succeed even if collections already exist or media hiccups. */
  async ensureReservedCollections(deviceId: string): Promise<void> {
    const res = await this.mediaFetch(`/v1/devices/${deviceId}/collections/ensure-reserved`, {
      method: 'POST',
      headers: this.mediaHeaders(),
    });
    if (res.ok) return;
    const detail = await res.text().catch(() => res.statusText);
    this.logger.warn(
      `ensure-reserved failed for device ${deviceId} (${res.status}): ${detail}`,
    );
  }

  async getQuota(deviceId: string): Promise<MediaQuotaResponse | null> {
    const res = await this.mediaFetch(`/v1/devices/${deviceId}/quota`, {
      method: 'GET',
      headers: this.mediaHeaders(),
    });
    if (!res.ok) {
      this.logger.warn(`quota fetch failed for device ${deviceId} (${res.status})`);
      return null;
    }
    return (await res.json()) as MediaQuotaResponse;
  }

  async listCollections(deviceId: string): Promise<MediaCollectionSummary[]> {
    const res = await this.mediaFetch(`/v1/devices/${deviceId}/collections`, {
      method: 'GET',
      headers: this.mediaHeaders(),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => res.statusText);
      throw new ServiceUnavailableException(
        `Media collections list failed (${res.status}): ${detail}`,
      );
    }
    return (await res.json()) as MediaCollectionSummary[];
  }

  async listSamplesPage(
    deviceId: string,
    collectionId: string,
    page = 1,
    limit = 40,
  ): Promise<MediaPaginatedSamples> {
    const encoded = encodeURIComponent(collectionId);
    const query = new URLSearchParams({
      page: String(page),
      limit: String(limit),
    });
    const res = await this.mediaFetch(
      `/v1/devices/${deviceId}/collections/${encoded}/samples?${query}`,
      {
        method: 'GET',
        headers: this.mediaHeaders(),
      },
    );
    if (!res.ok) {
      const detail = await res.text().catch(() => res.statusText);
      throw new ServiceUnavailableException(
        `Media samples list failed (${res.status}): ${detail}`,
      );
    }
    return (await res.json()) as MediaPaginatedSamples;
  }

  /** Fetches all pages (for catalog curation until cabinet UI paginates). */
  async listSamples(deviceId: string, collectionId: string): Promise<MediaSampleSummary[]> {
    const first = await this.listSamplesPage(deviceId, collectionId, 1, 40);
    const all = [...first.items];
    for (let page = 2; page <= first.totalPages; page += 1) {
      const next = await this.listSamplesPage(deviceId, collectionId, page, first.limit);
      all.push(...next.items);
    }
    return all;
  }

  async patchSampleLabel(
    deviceId: string,
    sampleId: string,
    body: { label?: string; notes?: string | null },
  ): Promise<MediaSampleSummary> {
    const res = await this.mediaFetch(`/v1/devices/${deviceId}/samples/${sampleId}`, {
      method: 'PATCH',
      headers: this.mediaHeaders(true),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => res.statusText);
      throw new ServiceUnavailableException(
        `Media sample patch failed (${res.status}): ${detail}`,
      );
    }
    return (await res.json()) as MediaSampleSummary;
  }
}
