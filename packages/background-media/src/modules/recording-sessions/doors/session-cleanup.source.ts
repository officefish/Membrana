/**
 * Источник признака очистки для `/quota` (#2736 блок m3; M3 П7): сессия прибора с наибольшим непустым
 * `cleanupSeq`. Номер ставит только подтверждённое освобождение; в сухом ходе его не ставит никто — ответ `null`.
 */
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';

export interface SessionCleanup { seq: number; sessionId: string; confirmedAt: string }
@Injectable()
export class SessionCleanupSource {
  constructor(private readonly prisma: PrismaService) {}
  async latestFor(deviceId: string): Promise<SessionCleanup | null> {
    const row = await this.prisma.recordingSession.findFirst({
      where: { deviceId, cleanupSeq: { not: null } },
      orderBy: { cleanupSeq: 'desc' },
      select: { id: true, cleanupSeq: true, releaseConfirmedAt: true },
    });
    // Номер без отметки подтверждения — порча строки: признак не выдаётся, прибор удержание не снимает.
    if (!row || row.cleanupSeq === null || !row.releaseConfirmedAt) return null;
    return { seq: row.cleanupSeq, sessionId: row.id, confirmedAt: row.releaseConfirmedAt.toISOString() };
  }
}
