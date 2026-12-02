import { Module } from '@nestjs/common';

import { RecordingSessionsTickScheduler } from './recording-sessions-tick.scheduler';

/** Пусковик тика сессий записи (#2736 m1). `ScheduleModule.forRoot()` поднимает `app.module.ts` (вне test); конфиг глобален. */
@Module({ providers: [RecordingSessionsTickScheduler] })
export class RecordingSessionsTickModule {}
