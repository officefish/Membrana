/**
 * Кольцо сессий в СУХОМ ХОДЕ (#2736 блок r1b, часть 1; M4 К3, К4, К6). Шаг тика между выборкой и папкой.
 *
 * Ключ выключен: заданию, закончившему выборку (`folder` / `waiting_live`) и ещё без плана, считается план вытеснения
 * и пишется В ЗАДАНИЕ — `outcomes.ring` и `ringSkipped` — условной записью, не меняющей ни фазу, ни статус.
 * Больше шаг не пишет НИЧЕГО: ни проб, ни наборов, ни строк вытеснения. Повтор — no-op. Ключ включён — шаг молчит.
 * Квоты нет — в задание идёт `ring: { unavailable }`, закрытие не падает. Прочий сбой — только код в `lastError`
 * (общий путь отказа сменил бы статус задания, а сухой шаг его не трогает); следующий тик считает заново.
 */
import { Inject, Injectable, Logger, Module, NotFoundException, type OnModuleInit } from '@nestjs/common';
import type { MediaSample } from '@membrana/media-library-service' with { 'resolution-mode': 'import' };

import { APP_CONFIG } from '../../../config/config.tokens';
import type { AppConfig } from '../../../config/env.schema';
import { BUFFER_COLLECTION_ID } from '../../../lib/collection-ids';
import type { RecordingSession, RecordingSessionCloseJob } from '../../../prisma/client';
import { PrismaModule } from '../../../prisma/prisma.module';
import { PrismaService } from '../../../prisma/prisma.service';
import { DevicesModule } from '../../devices/devices.module';
import { DevicesService } from '../../devices/devices.service';
import { bindCloseStep } from '../close/close-entry-points';
import { CLOSE_JOB_WAITING_LIVE, CLOSE_PHASE_AFTER_SELECT, closeErrorCode } from '../close/recording-session-close.runner';
import { RING_OUTCOME_KEY, planRing, type RingCandidate, type RingInput } from './ring-plan';

// ESM-пакет из CJS-сервера — только динамическим импортом (тот же приём, что у закрытия).
const loadCore = () => import('@membrana/media-library-service');

export const RING_PLAN_STEP = 'ring_plan';
export const RING_QUOTA_UNAVAILABLE = 'quota_unavailable';
export const [RING_PLAN_MAX_FAILURES, RING_PLAN_FAILED] = [5, 'ring_plan_failed'] as const; // потолок сбоев расчёта (счёт — `outcomes.ringPlanFailures`): дальше конечная запись, шаг задание не берёт и не шумит
const CLOSED_STATES = ['closed', 'closed_early'] as const;
const idsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
type Reader = Pick<PrismaService, 'recordingSession' | 'collection' | 'sample'>;

/** Всё, что нужно плану, кроме квоты. Только чтение. Жертвы ищутся от строк сессий прибора, не по именам и не перечнем наборов. */
export async function readRingInput(prisma: Reader, session: Pick<RecordingSession, 'id' | 'deviceId'>, job: Pick<RecordingSessionCloseJob, 'selectedIds' | 'pinnedIds'>): Promise<Omit<RingInput, 'quota'>> {
  const { isPinnedByHuman } = await loadCore();
  const { deviceId } = session;
  const wantedIds = [...idsOf(job.selectedIds), ...idsOf(job.pinnedIds)];
  const bufferSamples = await prisma.sample.findMany({ where: { deviceId, collectionId: BUFFER_COLLECTION_ID, id: { in: wantedIds } }, select: { id: true, sizeBytes: true } });
  const sessions = await prisma.recordingSession.findMany({ where: { deviceId, state: { in: [...CLOSED_STATES] }, folderCollectionId: { not: null }, folderEvictedAt: null }, select: { id: true, deviceId: true, closedAt: true, folderCollectionId: true } });
  const folderIds = sessions.map((s) => s.folderCollectionId!);
  const collections = await prisma.collection.findMany({ where: { deviceId, id: { in: folderIds } }, select: { id: true, deviceId: true, kind: true, systemKey: true } });
  const rows = await prisma.sample.findMany({ where: { deviceId, collectionId: { in: folderIds } }, select: { collectionId: true, sizeBytes: true, notes: true, label: true } });
  const candidates: RingCandidate[] = sessions.map((s) => ({
    session: s,
    collection: collections.find((c) => c.id === s.folderCollectionId) ?? null,
    // «Помеченные» — тот же предикат, что у уборки и выборки закрытия; он читает только заметку и метку.
    samples: rows.filter((r) => r.collectionId === s.folderCollectionId).map((r) => ({ sizeBytes: r.sizeBytes, pinned: isPinnedByHuman({ notes: r.notes ?? undefined, label: r.label } as unknown as MediaSample) })),
  }));
  return { currentSessionId: session.id, wantedIds, bufferSamples, candidates };
}

@Injectable()
export class RingDryStep implements OnModuleInit {
  private readonly logger = new Logger(RingDryStep.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly devices: DevicesService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'SESSION_PURGE_LIVE_ENABLED'>,
  ) {}

  onModuleInit(): void {
    bindCloseStep(RING_PLAN_STEP, (now) => this.runRingPlans(now));
  }

  async runRingPlans(now: Date): Promise<Record<string, number>> {
    if (this.config.SESSION_PURGE_LIVE_ENABLED === true) return {};
    const resting = { phase: CLOSE_PHASE_AFTER_SELECT, status: CLOSE_JOB_WAITING_LIVE };
    let ringPlans = 0;
    for (const job of await this.prisma.recordingSessionCloseJob.findMany({ where: resting, orderBy: { createdAt: 'asc' } })) {
      const outcomes = (job.outcomes ?? {}) as Record<string, unknown>;
      if (RING_OUTCOME_KEY in outcomes) continue;
      // Оптимистичная проверка: задание изменили между чтением и записью — запись не применяется, следующий тик считает заново.
      const write = (data: object) => this.prisma.recordingSessionCloseJob.updateMany({ where: { id: job.id, ...resting, updatedAt: job.updatedAt }, data });
      try {
        const session = await this.prisma.recordingSession.findUnique({ where: { id: job.sessionId } });
        if (!session) continue;
        const ring = await this.plan(session, job, now);
        ringPlans += (await write({ outcomes: { ...outcomes, [RING_OUTCOME_KEY]: ring }, ringSkipped: 'skippedPinned' in ring ? ring.skippedPinned : [] })).count;
      } catch (error) {
        const ringPlanFailures = (typeof outcomes.ringPlanFailures === 'number' ? outcomes.ringPlanFailures : 0) + 1;
        this.logger.warn({ sessionId: job.sessionId, error: error instanceof Error ? error.name : 'unknown', ringPlanFailures }, 'recording-sessions ring: dry plan failed');
        await write({ lastError: closeErrorCode(error, RING_PLAN_STEP), outcomes: { ...outcomes, ringPlanFailures, ...(ringPlanFailures >= RING_PLAN_MAX_FAILURES ? { [RING_OUTCOME_KEY]: { unavailable: RING_PLAN_FAILED } } : {}) } }).catch(() => undefined);
      }
    }
    return { ringPlans };
  }

  private async plan(session: RecordingSession, job: RecordingSessionCloseJob, now: Date) {
    // Квота — той же дверью, что у порога буфера: ось `userStorage`, байты. Нет квоты — план не считается, закрытие не падает.
    const quota = await this.devices.getQuota(session.deviceId).then((q) => q.userStorage, (error: unknown) => {
      if (error instanceof NotFoundException) return null;
      throw error;
    });
    if (!quota || !Number.isFinite(quota.limitBytes) || !Number.isFinite(quota.usedBytes)) return { unavailable: RING_QUOTA_UNAVAILABLE };
    const input = await readRingInput(this.prisma, session, job);
    return { ...planRing({ ...input, quota: { limitBytes: quota.limitBytes, usedBytes: quota.usedBytes } }), plannedAt: now.toISOString() };
  }
}

/** Сухой шаг кольца (#2736 r1b); тик зовёт его через `close-entry-points` после выборки и до папки. */
@Module({ imports: [PrismaModule, DevicesModule], providers: [RingDryStep] })
export class SessionRingModule {}
