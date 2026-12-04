/**
 * Зубы фазы удаления файлов остатка (#2736 v2b; M3 П5, П13). Prisma — подставная память (условия `where`, лиз);
 * диск НАСТОЯЩИЙ: временный каталог и настоящий `BlobStorageService.removeWithProof` (ложно-зелёное Дынина —
 * «already_absent без файла»). Лиз, путь отказа и доказательство удаления — настоящие. Порчи — в описании PR.
 */
import 'reflect-metadata';

import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BlobStorageService } from '../../../../blob/blob-storage.service';
import type { AppConfig } from '../../../../config/env.schema';
import { bindCloseStep, runPendingCloseJobs } from '../../close/close-entry-points';
import { RecordingSessionLifecycleService } from '../../lifecycle/recording-session-lifecycle.service';
import { DeleteFilesPhase } from './delete-files.phase';

type Row = Record<string, unknown>;
const T = (minutes: number) => new Date(Date.UTC(2026, 11, 4, 8, minutes));
const NOW = T(600);
const num = (v: unknown) => (v instanceof Date ? v.getTime() : v);
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    if (cond === null || cond instanceof Date || typeof cond !== 'object') return num(row[key]) === num(cond);
    const c = cond as { in?: unknown[]; lt?: unknown };
    if (c.in) return c.in.includes(row[key]);
    return row[key] != null && (num(row[key]) as number) < (num(c.lt) as number);
  });
}
function table(rows: Row[]) {
  const hit = (where: Row) => rows.filter((r) => matches(r, where));
  return {
    findMany: vi.fn(async ({ where }: { where: Row }) => hit(where)),
    findUnique: vi.fn(async ({ where }: { where: Row }) => (hit(where)[0] ? { ...hit(where)[0] } : null)),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => ({ count: hit(where).map((r) => Object.assign(r, data)).length })),
    count: vi.fn(async ({ where }: { where: Row }) => hit(where).length),
  };
}

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'membrana-v2b-')); vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined); });
afterEach(async () => { vi.restoreAllMocks(); bindCloseStep('delete_files', null); await rm(root, { recursive: true, force: true }); });
const put = async (ref: string, bytes = 7) => { await mkdir(dirname(join(root, ref)), { recursive: true }); await writeFile(join(root, ref), Buffer.alloc(bytes)); };
const onDisk = (ref: string) => existsSync(join(root, ref));

/** Остаток b/r1..b/r3 (файлы на диске); `samples` — строки, ещё ссылающиеся на пути. */
function make(o: { live?: boolean; refs?: unknown; samples?: Row[]; job?: Row } = {}) {
  const sessions: Row[] = [{ id: 'cur', deviceId: 'dev', state: 'pause', pauseReason: 'awaiting_release' }];
  const jobs: Row[] = [{ id: 'job-cur', sessionId: 'cur', phase: 'delete_files', status: 'pending', attempt: 0, nextAttemptAt: null, leaseUntil: null, storageRefs: o.refs ?? ['r1', 'r2', 'r3'].map((id) => ({ id, storageRef: `b/${id}` })), outcomes: { move: { moved: 1 }, delete: { deleted: 3 } }, lastError: null, createdAt: T(1), ...o.job }];
  const $transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma));
  const prisma = { recordingSession: table(sessions), recordingSessionCloseJob: table(jobs), sample: table(o.samples ?? []), $transaction };
  const blobs = new BlobStorageService({ MEDIA_BLOB_DIR: root } as AppConfig);
  const remove = vi.spyOn(blobs, 'removeWithProof');
  const phase = new DeleteFilesPhase(prisma as never, blobs, new RecordingSessionLifecycleService(prisma as never), { SESSION_PURGE_LIVE_ENABLED: o.live !== false });
  const touched = () => Object.values(prisma).flatMap((t) => (typeof t === 'function' ? [t] : Object.values(t))).reduce((n, f) => n + f.mock.calls.length, remove.mock.calls.length);
  const job = jobs[0]!;
  return { prisma, phase, remove, touched, job, files: () => (job.outcomes as Row).delete_files as Row };
}
const out = (removed: number, alreadyAbsent: number, stillReferenced: number, failed: number, bytesFreed: number, failedRefs: string[] = []) => ({ removed, alreadyAbsent, stillReferenced, failed, bytesFreed, failedRefs });
const failed = { storageRef: 'x', beforeExists: true, afterExists: true, action: 'failed' as const, bytesFreed: 0, error: 'rm:EBUSY' };

describe('фаза delete_files (файлы остатка) под боевым ключом', () => {
  it('(1) ключ выключен, шаг привязан — ни чтения, ни записи, файлы на месте; красный вход: ключ включён — шаг работает', async () => {
    await put('b/r1');
    const off = make({ live: false });
    off.phase.onModuleInit();
    expect([await runPendingCloseJobs(NOW), await off.phase.runDeleteFilesPhase(NOW), off.touched(), onDisk('b/r1'), off.job.phase]).toEqual([{}, {}, 0, true, 'delete_files']);
    const on = make();
    on.phase.onModuleInit();
    expect([await runPendingCloseJobs(NOW), onDisk('b/r1'), on.job.phase]).toEqual([{ deleteFilesRun: 1 }, false, 'verify']);
  });

  it('(2)(9) настоящий диск: путь без ссылок снят, живой путь (поздняя помеченная в папке сессии) — файл на месте; verify', async () => {
    await Promise.all([put('b/r1', 11), put('b/r2', 5), put('b/r3', 3)]);
    const m = make({ samples: [{ id: 'r2', collectionId: 'session-cur', storageRef: 'b/r2' }], job: { status: 'retry', attempt: 1, nextAttemptAt: T(500) } });
    expect(await m.phase.runDeleteFilesPhase(NOW)).toEqual({ deleteFilesRun: 1 });
    expect([onDisk('b/r1'), onDisk('b/r2'), onDisk('b/r3'), m.remove.mock.calls.map(([r]) => r)]).toEqual([false, true, false, ['b/r1', 'b/r3']]);
    expect(m.job).toMatchObject({ phase: 'verify', status: 'pending', attempt: 1, leaseUntil: null, lastError: null, nextAttemptAt: null, outcomes: { move: { moved: 1 }, delete: { deleted: 3 }, delete_files: out(2, 0, 1, 0, 14) } });
  });

  it('(3) рестарт до записи (П13): повтор прохода — already_absent, без ошибки, фаза verify', async () => {
    await put('b/r1');
    const m = make();
    const unwritten = { ...m.job };
    await m.phase.runDeleteFilesPhase(NOW);
    expect([onDisk('b/r1'), m.files()]).toEqual([false, out(1, 2, 0, 0, 7)]);
    Object.assign(m.job, unwritten); // процесс умер между файлами и записью итога: в базе прежнее задание
    await m.phase.runDeleteFilesPhase(NOW);
    expect([m.job.phase, m.job.lastError, m.files()]).toEqual(['verify', null, out(0, 3, 0, 0, 0)]);
  });

  it('(4) failed — один повтор: повтор успешен → removed; оба failed → в долг, фаза всё равно verify', async () => {
    await Promise.all([put('b/r1'), put('b/r2')]);
    const m = make({ refs: [{ storageRef: 'b/r1' }, { storageRef: 'b/r2' }] });
    m.remove.mockResolvedValueOnce(failed).mockRejectedValueOnce(new Error('EIO')).mockResolvedValueOnce(failed);
    await m.phase.runDeleteFilesPhase(NOW);
    expect([m.remove.mock.calls.map(([r]) => r), onDisk('b/r1'), onDisk('b/r2')]).toEqual([['b/r1', 'b/r1', 'b/r2', 'b/r2'], true, false]);
    expect([m.job.phase, m.job.status, m.files()]).toEqual(['verify', 'pending', out(1, 0, 0, 1, 7, ['b/r1'])]);
  });

  it('(5)(8) 150 отказов — failed=150, failedRefs ≤ 100; дубли пути в снимке — один путь, одна пара попыток', async () => {
    const refs = Array.from({ length: 150 }, (_, i) => ({ storageRef: `b/f${i}` }));
    const m = make({ refs: [...refs, ...refs] });
    m.remove.mockResolvedValue(failed);
    await m.phase.runDeleteFilesPhase(NOW);
    expect([m.remove.mock.calls.length, m.job.phase, m.files().failed, (m.files().failedRefs as string[]).length]).toEqual([300, 'verify', 150, 100]);
  });

  it.each([['объект', { storageRef: 'b/r1' }], ['элемент без storageRef', [{ storageRef: 'b/r1' }, { id: 'r2' }]]])('(6) битый снимок (%s) — retry, DeleteFilesSnapshotMalformed, ноль удалений', async (_n, refs) => {
    await put('b/r1');
    const m = make({ refs });
    await m.phase.runDeleteFilesPhase(NOW);
    expect([m.remove.mock.calls.length, onDisk('b/r1'), m.job.phase, m.job.status, m.job.lastError]).toEqual([0, true, 'delete_files', 'retry', 'delete_files_failed:DeleteFilesSnapshotMalformed']);
  });

  it('(7) чужой лиз во время прохода — итог не пишется; сбой проверки ссылок — failCloseJob', async () => {
    const m = make();
    m.prisma.sample.count.mockImplementation(async () => ((m.job.leaseUntil = T(700)), 0));
    await m.phase.runDeleteFilesPhase(NOW);
    expect([m.job.phase, m.job.outcomes, m.job.leaseUntil]).toEqual(['delete_files', { move: { moved: 1 }, delete: { deleted: 3 } }, T(700)]);
    const b = make();
    b.prisma.sample.count.mockRejectedValue(Object.assign(new Error('db'), { name: 'DbDown' }));
    await b.phase.runDeleteFilesPhase(NOW);
    expect([b.remove.mock.calls.length, b.job.phase, b.job.status, b.job.lastError]).toEqual([0, 'delete_files', 'retry', 'delete_files_failed:DbDown']);
  });
});
