/**
 * Зубы приёма политики сессий записи (эпик #2736, блок s0 — носители, машины нет).
 * Порчи: сдвинуть границу 30/600 → красный; принять критерий вне словаря → красный; взять
 * отметку включения у клиента, сбросить её при выключении или сдвинуть вторым включением →
 * красный; затереть поле, которого в разноске нет → красный; посчитать `sessionCleanup` → красный.
 */
import { readFileSync } from 'node:fs';
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { SESSION_CRITERIA, SESSION_POLICY_DENY_REASON } from './session-policy';

const CONFIG = { MEDIA_USER_STORAGE_QUOTA_BYTES_PER_DEVICE: 1_000, MEDIA_BUFFER_QUOTA_BYTES_PER_DEVICE: 2_000, MEDIA_DEFAULT_DATASET_CATALOG_ID: 'catalog-free', MEDIA_DEFAULT_MAX_USER_WORKSPACES: 3 } as never;
const CONTEXT = { membraneId: 'm-1', userStorageQuotaBytes: '10000', bufferQuotaBytes: '2000', datasetCatalogId: 'catalog-checkpoint' };
const COLUMN = { enabled: 'sessionPolicyEnabled', durationMinutes: 'sessionPolicyDurationMinutes', selectionLimit: 'sessionPolicySelectionLimit', criterion: 'sessionPolicyCriterion' };
const EARLIER = new Date('2026-12-01T00:00:00Z');

type Row = Record<string, unknown>;
type Args = { where: Row; data: Row };

/** Строка прибора живёт между вызовами; `updateMany` пишет ТОЛЬКО при совпавшем условии, как БД. */
function makeService(over: Row = {}) {
  const base = { id: 'dev-1', name: 'lab', kind: 'other', createdAt: EARLIER, membraneId: 'm-1', tariffContractVersion: 2 };
  const row: Row = { ...base, bufferPolicy: 'stop', bufferPolicyParams: null, sessionPolicyEnabled: false, sessionEnabledAt: null, ...over };
  const prisma = {
    device: {
      findUnique: vi.fn(async () => row),
      update: vi.fn(async ({ data }: Args) => Object.assign(row, data)),
      updateMany: vi.fn(async ({ where, data }: Args) => {
        const hit = Object.entries(where).every(([k, v]) => row[k] === v);
        if (hit) Object.assign(row, data);
        return { count: hit ? 1 : 0 };
      }),
    },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    sample: { findMany: vi.fn(async () => []) },
    deviceWorkspace: { count: vi.fn(async () => 0) },
  };
  const service = new DevicesService(prisma as never, CONFIG, {} as never);
  const sync = (sessionPolicy?: unknown) => service.syncMembraneContext('dev-1', { ...CONTEXT, sessionPolicy });
  /** Колонки сессии, ушедшие в последний `update`. */
  const written = () => Object.keys(prisma.device.update.mock.calls.at(-1)?.[0].data ?? {}).filter((k) => k.startsWith('session'));
  return { service, sync, row, prisma, written };
}

describe('политика сессий: границы приёма', () => {
  const BAD_DURATION = [{ durationMinutes: 29 }, { durationMinutes: 601 }, { durationMinutes: 240.5 }, { durationMinutes: '240' }];
  const BAD_OTHER = [{ selectionLimit: 0 }, { selectionLimit: 10_001 }, { criterion: 'loudest' }, { enabled: 'true' }, null, 'on'];
  it.each([...BAD_DURATION, ...BAD_OTHER])('отказ %o — доменный, в базу ничего не пишется', async (policy) => {
    const s = makeService();
    expect(await s.sync(policy)).toEqual({ ok: false, reason: SESSION_POLICY_DENY_REASON });
    expect(s.prisma.device.update).not.toHaveBeenCalled();
    expect(s.prisma.device.updateMany).not.toHaveBeenCalled();
  });

  const GOOD = [{ durationMinutes: 30 }, { durationMinutes: 600 }, { selectionLimit: 1 }, { selectionLimit: 10_000 }];
  it.each([...GOOD, { criterion: 'spectral-variety' }, { criterion: 'drone-likeness' }])('приём %o — и только это поле: остальные колонки сессии не тронуты', async (policy) => {
    const s = makeService();
    expect((await s.sync(policy)).ok).toBe(true);
    const [key, value] = Object.entries(policy)[0]!;
    expect(s.written()).toEqual([COLUMN[key as keyof typeof COLUMN]]);
    expect(s.row[COLUMN[key as keyof typeof COLUMN]]).toBe(value);
  });

  it('без объекта (старый кабинет) и с пустым объектом колонки сессии не тронуты', async () => {
    for (const policy of [undefined, {}]) {
      const s = makeService({ sessionPolicyEnabled: true });
      await s.sync(policy);
      expect(s.written()).toEqual([]);
      expect(s.prisma.device.updateMany).not.toHaveBeenCalled();
    }
  });
});

describe('политика сессий: отметку включения ставит только сервер', () => {
  it('false → true: now(); второе включение отметку не двигает; выключение не сбрасывает', async () => {
    const s = makeService();
    const before = Date.now();
    await s.sync({ enabled: true });
    const stamp = s.row.sessionEnabledAt as Date;
    expect(s.row.sessionPolicyEnabled).toBe(true);
    expect(stamp.getTime()).toBeGreaterThanOrEqual(before);

    await s.sync({ enabled: true });
    expect(s.row.sessionEnabledAt).toBe(stamp);
    // Отметка идёт ТОЛЬКО условной записью «политика ещё выключена» — не чтением-потом-записью.
    for (const [call] of s.prisma.device.updateMany.mock.calls) {
      expect(call.where).toEqual({ id: 'dev-1', sessionPolicyEnabled: false });
      expect(Object.keys(call.data)).toEqual(['sessionPolicyEnabled', 'sessionEnabledAt']);
    }

    await s.sync({ enabled: false });
    expect(s.row.sessionPolicyEnabled).toBe(false);
    expect(s.row.sessionEnabledAt).toBe(stamp);
    expect(s.written()).toEqual(['sessionPolicyEnabled']);
  });

  it('включение: отметка и разноска — ОДНА транзакция из двух операций, а не два независимых вызова', async () => {
    const s = makeService();
    await s.sync({ enabled: true, durationMinutes: 60 });
    expect([s.prisma.$transaction, s.prisma.device.updateMany, s.prisma.device.update].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
    const ops = s.prisma.$transaction.mock.calls[0]![0];
    expect(ops).toHaveLength(2);
    expect(ops[0]).toBe(s.prisma.device.updateMany.mock.results[0]!.value);
    expect(ops[1]).toBe(s.prisma.device.update.mock.results[0]!.value);
    await s.sync({ durationMinutes: 90 }); // без включения транзакция не нужна
    expect(s.prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('регистрация с включённой политикой ставит отметку включения временем сервера; без включения — не ставит', async () => {
    const create = vi.fn(async ({ data }: { data: Row }) => ({ id: 'dev-new', ...data }));
    const keys = { issue: async () => ({ outcome: 'issued', key: { raw: 'r', keyId: 'k', createdAt: EARLIER } }) };
    const service = new DevicesService({ device: { create } } as never, CONFIG, keys as never);
    const before = Date.now();
    await service.register('lab', 'other' as never, { ...CONTEXT, sessionPolicy: { enabled: true, sessionEnabledAt: '2020-01-01T00:00:00.000Z' } });
    const on = create.mock.calls[0]![0].data;
    expect(on.sessionPolicyEnabled).toBe(true);
    expect((on.sessionEnabledAt as Date).getTime()).toBeGreaterThanOrEqual(before);
    for (const sessionPolicy of [{ enabled: false }, { durationMinutes: 60 }, undefined]) await service.register('lab', 'other' as never, { ...CONTEXT, sessionPolicy });
    for (const [call] of create.mock.calls.slice(1)) expect(call.data).not.toHaveProperty('sessionEnabledAt');
  });

  it('значение от клиента не принимается ни под каким именем', async () => {
    const forged = '2020-01-01T00:00:00.000Z';
    const kept = makeService();
    await kept.sync({ durationMinutes: 60, enabledAt: forged, sessionEnabledAt: forged });
    expect(kept.row.sessionEnabledAt).toBeNull();
    expect(kept.written()).toEqual(['sessionPolicyDurationMinutes']);

    const on = makeService();
    await on.sync({ enabled: true, enabledAt: forged, sessionEnabledAt: forged });
    expect((on.row.sessionEnabledAt as Date).toISOString()).not.toBe(forged);

    // Контроллер несёт только объект `sessionPolicy`; поле уровня контекста до сервиса не доходит.
    const devices = { syncMembraneContext: vi.fn(async () => ({ ok: false, reason: SESSION_POLICY_DENY_REASON })) };
    const membrane = { ...CONTEXT, sessionPolicy: { enabled: true }, sessionEnabledAt: forged };
    await new DevicesController(devices as never).syncMembrane('dev-1', { membrane } as never);
    const passed = (devices.syncMembraneContext.mock.calls[0] as unknown[])[1];
    expect(passed).toMatchObject({ sessionPolicy: { enabled: true } });
    expect(passed).not.toHaveProperty('sessionEnabledAt');
  });
});

describe('политика сессий: регистрация и схема', () => {
  it('регистрация с политикой вне домена — 400, прибор не создаётся', async () => {
    const create = vi.fn();
    const service = new DevicesService({ device: { create } } as never, CONFIG, {} as never);
    const bad = { ...CONTEXT, sessionPolicy: { durationMinutes: 29 } };
    await expect(service.register('lab', 'other' as never, bad)).rejects.toBeInstanceOf(BadRequestException);
    expect(create).not.toHaveBeenCalled();
  });

  it('умолчание критерия в схеме — из словаря; оба уникальных ключа сессии есть в миграции', () => {
    const read = (rel: string) => readFileSync(new URL(`../../../prisma/${rel}`, import.meta.url), 'utf8');
    const literal = read('schema.prisma').match(/sessionPolicyCriterion\s+String\s+@default\("([^"]+)"\)/)?.[1];
    expect(SESSION_CRITERIA).toContain(literal);
    const sql = read('migrations/20261202120000_recording_session_carriers/migration.sql');
    expect(sql).toContain(`DEFAULT '${literal}'`);
    for (const column of ['seq', 'cleanupSeq']) {
      expect(sql).toContain(`CREATE UNIQUE INDEX "RecordingSession_deviceId_${column}_key" ON "RecordingSession"("deviceId", "${column}");`);
    }
  });
});

describe('/quota: провод sessionCleanup', () => {
  it('поле корня есть и равно null — и при включённой политике тоже', async () => {
    expect((await makeService().service.getQuota('dev-1')).sessionCleanup).toBeNull();
    const enabled = makeService({ sessionPolicyEnabled: true, sessionEnabledAt: EARLIER });
    expect(await enabled.service.getQuota('dev-1')).toHaveProperty('sessionCleanup', null);
  });
});
