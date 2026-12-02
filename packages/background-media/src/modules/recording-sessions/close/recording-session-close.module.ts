import { Module } from '@nestjs/common';

import { BlobModule } from '../../../blob/blob.module';
import { PrismaModule } from '../../../prisma/prisma.module';
import { RecordingSessionLifecycleModule } from '../lifecycle/recording-session-lifecycle.module';
import { RecordingSessionCloseRunner } from './recording-session-close.runner';

/** Закрытие сессии записи (#2736 m2): исполнитель фазы выборки; тик зовёт его через `close-entry-points`. */
@Module({
  imports: [PrismaModule, BlobModule, RecordingSessionLifecycleModule],
  providers: [RecordingSessionCloseRunner],
})
export class RecordingSessionCloseModule {}
