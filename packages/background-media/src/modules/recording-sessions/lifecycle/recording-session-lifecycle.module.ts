import { Module } from '@nestjs/common';

import { PrismaModule } from '../../../prisma/prisma.module';
import { RecordingSessionLifecycleService } from './recording-session-lifecycle.service';
import { RecordingSessionTickController } from './recording-session-tick.controller';

/** Жизненный цикл сессии записи (#2736 m1): дверь тика и служба; служба экспортируется исполнителю закрытия (m2). */
@Module({
  imports: [PrismaModule],
  controllers: [RecordingSessionTickController],
  providers: [RecordingSessionLifecycleService],
  exports: [RecordingSessionLifecycleService],
})
export class RecordingSessionLifecycleModule {}
