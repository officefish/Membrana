/** Зубы политики сессии в кабинете (p1 #2736, вердикт M1): правило привязки, границы, запись → разноска, текст миграции. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { DOWNGRADE_CRITERIA } from '../../domain/downgrade-policy';
import { MembraneSessionPolicyService } from './membrane-session-policy.service';
import { DEFAULT_SESSION_POLICY, SESSION_POLICY_BOUNDS, explainDeviceSessionPolicy, parseSessionPolicy } from './session-policy';

const OWN = { sessionPolicyEnabled: true, sessionPolicyDurationMinutes: 90, sessionPolicySelectionLimit: 50, sessionPolicyCriterion: 'drone-likeness' };
const OWN_POLICY = { enabled: true, durationMinutes: 90, selectionLimit: 50, criterion: 'drone-likeness' };
const SHARED = { enabled: true, durationMinutes: 600, selectionLimit: 10000, criterion: 'spectral-variety' };
const BODY = { enabled: true, durationMinutes: 120, selectionLimit: 300, criterion: 'spectral-variety' };

describe('правило: действующая = привязка ? мембрана : прибор', () => {
  it('привязка стоит → значения мембраны, subject=membrane; строка прибора не тронута', () => {
    const device = { ...OWN };
    expect(explainDeviceSessionPolicy({ membrane: { ...SHARED, binding: true }, device })).toEqual({ policy: SHARED, subject: 'membrane' });
    expect(device).toEqual(OWN);
  });

  it('привязка снята или строки мембраны нет → значения прибора как есть (возврат после снятия)', () => {
    expect(explainDeviceSessionPolicy({ membrane: { ...SHARED, binding: false }, device: OWN })).toEqual({ policy: OWN_POLICY, subject: 'device' });
    expect(explainDeviceSessionPolicy({ membrane: null, device: OWN })).toEqual({ policy: OWN_POLICY, subject: 'device' });
  });

  it('нет строки мембраны и прибор без своих значений → умолчания: выкл., 240, 200, loudness-over-floor', () => {
    const expected = { policy: { enabled: false, durationMinutes: 240, selectionLimit: 200, criterion: 'loudness-over-floor' }, subject: 'device' };
    expect(explainDeviceSessionPolicy({ membrane: null, device: {} })).toEqual(expected);
    expect(explainDeviceSessionPolicy({ membrane: undefined, device: null })).toEqual(expected);
    expect(DEFAULT_SESSION_POLICY).toEqual(expected.policy);
  });
});

describe('гейт записи: границы и закрытый список', () => {
  it.each([
    [{ durationMinutes: 29 }, 'duration_out_of_range'],
    [{ durationMinutes: 601 }, 'duration_out_of_range'],
    [{ durationMinutes: 60.5 }, 'duration_out_of_range'],
    [{ selectionLimit: 0 }, 'selection_limit_out_of_range'],
    [{ selectionLimit: 10001 }, 'selection_limit_out_of_range'],
    [{ criterion: 'loudest' }, 'unknown_criterion'],
    [{ enabled: 'true' }, 'enabled_invalid'],
  ])('%j → отказ %s', (patch, reason) => {
    expect(parseSessionPolicy({ ...BODY, ...patch })).toEqual({ ok: false, reason });
  });

  it('края 30/600 и 1/10000 приняты; пустое тело — отказ', () => {
    for (const patch of [{ durationMinutes: 30 }, { durationMinutes: 600 }, { selectionLimit: 1 }, { selectionLimit: 10000 }]) {
      expect(parseSessionPolicy({ ...BODY, ...patch })).toEqual({ ok: true, policy: { ...BODY, ...patch } });
    }
    expect(parseSessionPolicy(null).ok).toBe(false);
  });
});

function make(over: { session?: Record<string, unknown>; node?: unknown; sync?: { updated: number; failed: number } } = {}) {
  const store = { session: over.session ?? null, device: { nodeId: 'n-1', ...OWN } as Record<string, unknown> };
  const node = 'node' in over ? over.node : { id: 'n-1', membrane: { id: 'm-1', userId: 'u-1' }, device: store.device };
  const prisma = {
    node: { findUnique: vi.fn(async () => node) },
    membraneSessionPolicy: {
      findUnique: vi.fn(async () => store.session),
      upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => (store.session = create)),
    },
    device: { update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(store.device, data)) },
  };
  const sync = over.sync ?? { updated: 1, failed: 0 };
  const fanout = { syncAllNodes: vi.fn(async () => sync), syncNode: vi.fn(async () => sync) };
  return { service: new MembraneSessionPolicyService(prisma as never, fanout as never), prisma, fanout, store };
}

describe('служба политики сессии: запись → разноска', () => {
  it('мембрана: запись с привязкой → upsert и разноска на ВСЕ приборы; строки приборов не перезаписаны', async () => {
    const { service, prisma, fanout } = make();
    expect(await service.readMembranePolicy('m-1')).toEqual({ sessionPolicy: DEFAULT_SESSION_POLICY, binding: false, isDefault: true });
    const written = { sessionPolicy: BODY, binding: true };
    expect(await service.setMembranePolicy('m-1', { ...BODY, binding: true })).toEqual({ ok: true, ...written, contextSync: { updated: 1, failed: 0 } });
    expect(fanout.syncAllNodes).toHaveBeenCalledWith('m-1');
    expect(await service.readMembranePolicy('m-1')).toEqual({ ...written, isDefault: false });
    expect(prisma.device.update).not.toHaveBeenCalled();
  });

  it('мембрана: негодное тело или binding не булево → отказ, ни записи, ни разноски', async () => {
    for (const body of [{ ...BODY, durationMinutes: 601, binding: true }, { ...BODY }, { ...BODY, binding: 'yes' }]) {
      const { service, prisma, fanout } = make();
      expect((await service.setMembranePolicy('m-1', body)).ok).toBe(false);
      expect(prisma.membraneSessionPolicy.upsert).not.toHaveBeenCalled();
      expect(fanout.syncAllNodes).not.toHaveBeenCalled();
    }
  });

  it('отказ сервера записей (session_policy_invalid → failed) запись НЕ отменяет: ok и хранимое = записанное', async () => {
    const { service, prisma, store } = make({ sync: { updated: 0, failed: 1 } });
    expect(await service.setMembranePolicy('m-1', { ...BODY, binding: true })).toMatchObject({ ok: true, contextSync: { updated: 0, failed: 1 } });
    expect(store.session).toEqual({ membraneId: 'm-1', ...BODY, binding: true });
    expect(prisma.membraneSessionPolicy.upsert).toHaveBeenCalledTimes(1);
  });

  it('прибор: запись в свои колонки и разноска на ЭТОТ прибор; чтение называет, чья строка действует', async () => {
    const { service, fanout, store } = make();
    expect(await service.setNodePolicy('u-1', 'n-1', BODY)).toEqual({ ok: true, nodeId: 'n-1', sessionPolicy: BODY, contextSync: { updated: 1, failed: 0 } });
    expect(store.device).toMatchObject({ sessionPolicyEnabled: true, sessionPolicyDurationMinutes: 120, sessionPolicySelectionLimit: 300, sessionPolicyCriterion: 'spectral-variety' });
    expect(fanout.syncNode).toHaveBeenCalledWith('m-1', 'n-1');
    expect(await service.readNodePolicy('u-1', 'n-1')).toEqual({ nodeId: 'n-1', sessionPolicy: BODY, effectiveSessionPolicy: BODY, subject: 'device' });
  });

  it('прибор: негодное тело → отказ гейта, ни записи, ни разноски', async () => {
    const { service, prisma, fanout } = make();
    expect(await service.setNodePolicy('u-1', 'n-1', { ...BODY, selectionLimit: 10001 })).toEqual({ ok: false, reason: 'selection_limit_out_of_range' });
    expect(prisma.device.update).not.toHaveBeenCalled();
    expect(fanout.syncNode).not.toHaveBeenCalled();
  });

  it('прибор: привязка стоит → binding_active, действует мембрана; не сопряжён → node_not_paired; чужой → 403; нет узла → 404', async () => {
    const bound = make({ session: { ...SHARED, binding: true } });
    expect(await bound.service.setNodePolicy('u-1', 'n-1', BODY)).toEqual({ ok: false, reason: 'binding_active' });
    expect(bound.prisma.device.update).not.toHaveBeenCalled();
    expect(await bound.service.readNodePolicy('u-1', 'n-1')).toMatchObject({ sessionPolicy: OWN_POLICY, effectiveSessionPolicy: SHARED, subject: 'membrane' });
    const unpaired = make({ node: { id: 'n-1', membrane: { id: 'm-1', userId: 'u-1' }, device: null } });
    expect(await unpaired.service.setNodePolicy('u-1', 'n-1', BODY)).toEqual({ ok: false, reason: 'node_not_paired' });
    await expect(make().service.setNodePolicy('u-2', 'n-1', BODY)).rejects.toMatchObject({ status: 403 });
    await expect(make({ node: null }).service.readNodePolicy('u-1', 'n-1')).rejects.toMatchObject({ status: 404 });
  });

  it('прибор: несопряжённый узел — запись отвечает node_not_paired и при стоящей привязке; чтение отдаёт умолчания', async () => {
    const node = { id: 'n-1', membrane: { id: 'm-1', userId: 'u-1' }, device: null };
    const bound = make({ node, session: { ...SHARED, binding: true } });
    expect(await bound.service.setNodePolicy('u-1', 'n-1', BODY)).toEqual({ ok: false, reason: 'node_not_paired' });
    expect(await make({ session: { ...SHARED, binding: true } }).service.setNodePolicy('u-1', 'n-1', BODY)).toEqual({ ok: false, reason: 'binding_active' });
    const own = { nodeId: 'n-1', sessionPolicy: DEFAULT_SESSION_POLICY };
    expect(await make({ node }).service.readNodePolicy('u-1', 'n-1')).toEqual({ ...own, effectiveSessionPolicy: DEFAULT_SESSION_POLICY, subject: 'device' });
    expect(await bound.service.readNodePolicy('u-1', 'n-1')).toEqual({ ...own, effectiveSessionPolicy: SHARED, subject: 'membrane' });
  });

  it('порядок несущий: рассылка идёт ПОСЛЕ успешной записи — не раньше и не вместо неё', async () => {
    const { service, prisma, fanout } = make();
    await service.setMembranePolicy('m-1', { ...BODY, binding: false });
    const [written] = prisma.membraneSessionPolicy.upsert.mock.invocationCallOrder;
    const [fanned] = fanout.syncAllNodes.mock.invocationCallOrder;
    expect(written).toBeLessThan(fanned!);

    const failing = make();
    failing.prisma.membraneSessionPolicy.upsert.mockRejectedValueOnce(new Error('db down'));
    await expect(failing.service.setMembranePolicy('m-1', { ...BODY, binding: false })).rejects.toThrow('db down');
    expect(failing.fanout.syncAllNodes).not.toHaveBeenCalled();
  });

  it('рассылка бросила (как у политики буфера — исключение уходит наружу): запись уже сделана и остаётся', async () => {
    const { service, prisma, fanout, store } = make();
    fanout.syncAllNodes.mockRejectedValueOnce(new Error('fanout down'));
    await expect(service.setMembranePolicy('m-1', { ...BODY, binding: true })).rejects.toThrow('fanout down');
    expect(prisma.membraneSessionPolicy.upsert).toHaveBeenCalledTimes(1);
    expect(store.session).toEqual({ membraneId: 'm-1', ...BODY, binding: true });
    expect(await service.readMembranePolicy('m-1')).toEqual({ sessionPolicy: BODY, binding: true, isDefault: false });
  });
});

describe('миграция и схема — текстом', () => {
  const root = resolve(__dirname, '../../../prisma');
  const sql = readFileSync(resolve(root, 'migrations/20261202120000_session_policy/migration.sql'), 'utf8');
  const schema = readFileSync(resolve(root, 'schema.prisma'), 'utf8');
  const statements = sql.split('\n').filter((line) => !line.trimStart().startsWith('--')).join('\n');

  it('первый оператор — lock_timeout; уникальный индекс на membraneId; backfill строк нет', () => {
    expect(statements.trimStart().startsWith("SET lock_timeout = '5s';")).toBe(true);
    expect(statements).toContain('CREATE UNIQUE INDEX "MembraneSessionPolicy_membraneId_key" ON "MembraneSessionPolicy"("membraneId")');
    expect(statements).not.toMatch(/INSERT INTO/);
  });

  it('умолчание критерия в схеме = в миграции = в домене (прибор и мембрана)', () => {
    const inSchema = [...schema.matchAll(/(?:sessionPolicyCriterion|criterion)\s+String\s+@default\("([^"]+)"\)/g)].map((m) => m[1]);
    const inSql = [...statements.matchAll(/"(?:sessionPolicyCriterion|criterion)" TEXT NOT NULL DEFAULT '([^']+)'/g)].map((m) => m[1]);
    expect(inSchema).toEqual([DEFAULT_SESSION_POLICY.criterion, DEFAULT_SESSION_POLICY.criterion]);
    expect(inSql).toEqual(inSchema);
  });

  // Порчи: сдвинуть границу или убрать критерий в SQL ИЛИ в константах домена → красный (два пояса расходятся молча).
  it('CHECK обеих таблиц держат те же границы и тот же закрытый список, что домен', () => {
    const { durationMinutes, selectionLimit } = SESSION_POLICY_BOUNDS;
    const criteria = DOWNGRADE_CRITERIA.map((c) => `'${c}'`).join(', ');
    const expected = (table: string, column: (field: string) => string) =>
      [
        [column('durationMinutes'), `BETWEEN ${durationMinutes.min} AND ${durationMinutes.max}`],
        [column('selectionLimit'), `BETWEEN ${selectionLimit.min} AND ${selectionLimit.max}`],
        [column('criterion'), `IN (${criteria})`],
      ].map(([name, body]) => `CONSTRAINT "${table}_${name}_check" CHECK ("${name}" ${body})`);
    const onDevice = (field: string) => `sessionPolicy${field[0]!.toUpperCase()}${field.slice(1)}`;
    const checks = [...expected('Device', onDevice), ...expected('MembraneSessionPolicy', (field) => field)];
    for (const check of checks) expect(statements).toContain(check);
    // Ровно эти шесть: лишний или ослабленный CHECK (например, второй с другими границами) не пройдёт незамеченным.
    expect([...statements.matchAll(/CONSTRAINT "[^"]+_check" CHECK \(.+\)(?=[,;]?$)/gm)].map((m) => m[0]).sort()).toEqual([...checks].sort());
    expect([durationMinutes, selectionLimit]).toEqual([{ min: 30, max: 600 }, { min: 1, max: 10000 }]);
  });
});
